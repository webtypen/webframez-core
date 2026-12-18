import { timeApiCall } from "../Hooks/ApiTiming";
import { AsyncLocalStorage } from "async_hooks";
import { randomUUID } from "crypto";
import cloneDeep from "lodash/cloneDeep";
import get from "lodash/get";
import isEqual from "lodash/isEqual";
import { Config } from "../Config";
import { DBConnection } from "../Database/DBConnection";
import { ErrorHandler } from "../ErrorHandling/ErrorHandler";
import { QueueExecutionContext } from "../Queue/QueueExecutionContext";
import { dataActivityProvenance } from "./DataActivityProvenance";
import type { Request } from "../Router/Request";
import { dataActivityChanges, DataActivityEventLimitError } from "./DataActivityDiff";
import { DataActivityBudget, DataActivityLimitError, dataActivityLimits } from "./DataActivityLimits";
import type { DataActivityConfig, DataActivityContext, DataActivityModelOptions, DataActivityRecord, DataActivitySetting, DataActivityWrite } from "./DataActivityTypes";

type Target = {
    modelClass?: Function;
    model?: string;
    collection: string;
    connection?: string;
    primaryKey: string;
    id: () => any;
    load: (id: any) => Promise<{ exists: boolean; data?: any; limited?: boolean }>;
    options: DataActivityConfig;
    enabled: boolean;
};

type PendingEvent = { target: Target; event: DataActivityRecord };

type WriteScope = { target: Target; parent?: WriteScope; pending: PendingEvent[]; closed?: boolean; observed?: boolean; overlap?: boolean;
    snapshot?: { id: string; data: any; exists: boolean; limited: boolean; policy: string } };

type ContextScope = DataActivityContext & { request?: Request; internal?: boolean };

const defaultsExcluded = ["__builder", "__referenceRevision"];

function options(value?: DataActivitySetting): DataActivityModelOptions {
    return typeof value === "boolean" ? { enabled: value } : value || {};
}

/** Fail-open activity capture. It never changes a write's filter, validation or return value. */
export class DataActivity {
    private static context = new AsyncLocalStorage<ContextScope>();
    private static writes = new AsyncLocalStorage<WriteScope>();
    private static active = new Map<string, Set<WriteScope>>();
    private static counters = { written: 0, failed: 0, snapshotLimit: 0, changesLimit: 0, eventLimit: 0, concurrentWrite: 0 };
    private static instrumentedModels = new WeakSet<Function>();

    /** Process-local monotonic metrics for an existing monitoring endpoint. Never contains IDs or field values. */
    static statistics() {
        return { ...this.counters };
    }

    /** Opt driver Model subclasses with overriding write methods into passive capture. Register once at setup. */
    static instrumentModel(model: new (...args: any[]) => any) {
        if (this.instrumentedModels.has(model)) return;
        this.instrumentedModels.add(model);
        for (const method of ["save", "update", "delete"]) {
            const descriptor = Object.getOwnPropertyDescriptor(model.prototype, method);
            if (typeof descriptor?.value !== "function") continue;
            const original = descriptor.value;
            Object.defineProperty(model.prototype, method, { ...descriptor, value: function (this: any, ...args: any[]) {
                return DataActivity.track({ model: this, action: method === "delete" ? "delete" : "save",
                    values: () => method === "update" ? args[0] : method === "save" ? this.getModelData?.() : undefined,
                }, () => original.apply(this, args));
            } });
        }
        for (const method of ["create", "createMany", "updateOneWhere", "updateManyWhere", "updateReturning", "findOneAndUpdate", "deleteOneWhere", "deleteManyWhere"]) {
            const descriptor = Object.getOwnPropertyDescriptor(model, method);
            if (typeof descriptor?.value !== "function") continue;
            const original = descriptor.value;
            Object.defineProperty(model, method, { ...descriptor, value: async function (this: any, ...args: any[]) {
                const instance = new this();
                if (method === "create") {
                    let result: any;
                    return DataActivity.track({ model: instance, action: "save", id: () => result?.[instance.__primaryKey] ?? args[0]?.[instance.__primaryKey] },
                        async () => { result = await original.apply(this, args); return result; });
                }
                return DataActivity.operation({ model: instance, action: method.startsWith("delete") ? "delete" : "save" }, method,
                    method === "createMany" ? {} : args[0], method.startsWith("update") || method === "findOneAndUpdate" ? args[1] : undefined,
                    () => original.apply(this, args));
            } });
        }
    }

    static withContext<T>(context: DataActivityContext, callback: () => T): T {
        const merged = { ...this.context.getStore(), ...context };
        const provenance = dataActivityProvenance({ ...(QueueExecutionContext.getContext().dataActivity as any), ...merged });
        const run = () => this.context.run(merged, () => Object.keys(provenance).length
            ? QueueExecutionContext.withMetadata({ dataActivity: provenance }, callback) : callback());
        const api = context.apiFunction;
        return typeof api?.scope === "string" && typeof api.name === "string" ? timeApiCall(api.scope, api.name, run) : run();
    }

    static withRequest<T>(request: Request, callback: () => T): T {
        return this.context.run({ ...this.context.getStore(), request,
            requestId: this.context.getStore()?.requestId || randomUUID() }, callback);
    }

    private static config(): DataActivityConfig {
        return Config.get("dataActivity") || {};
    }

    private static target(input: DataActivityWrite): Target {
        const model = typeof input.model === "function" ? new input.model() : input.model;
        const config = this.config(), modelOptions = options(model?.__dataActivity), override = options(input.setting);
        const resolved = { ...config, ...modelOptions, ...override };
        resolved.excludeFields = [...defaultsExcluded, ...(config.excludeFields || []), ...(model?.__hidden || []),
            ...(modelOptions.excludeFields || []), ...(override.excludeFields || [])];
        const collection = input.collection ?? model?.__table ?? "";
        const connection = input.connection ?? model?.__connection ?? Config.get("database.defaultConnection");
        const primaryKey = input.primaryKey ?? model?.__primaryKey ?? "_id";
        return {
            modelClass: model?.constructor, model: model?.constructor?.name, collection, connection, primaryKey, options: resolved,
            enabled: !!resolved.enabled && config.shouldTrack?.(collection, input.source || this.context.getStore()?.source, model?.constructor) !== false
                && collection !== (config.collection || "data_activities") && collection !== "data_activities",
            id: input.id || (() => model?.[primaryKey]),
            load: async id => {
                if (id == null) return { exists: false };
                if (input.load) {
                    const data = await input.load(id);
                    return { exists: data != null, data };
                }
                if (config.readSnapshot) return config.readSnapshot({ collection, connection, primaryKey, id,
                    maxBytes: dataActivityLimits(resolved).maxSnapshotBytes, ...(input.primaryKeyPlain ? { primaryKeyPlain: true } : {}) });
                if (input.fallbackLoad) {
                    const data = await input.fallbackLoad(id);
                    return { exists: data != null, data };
                }
                const store = await DBConnection.getDocumentStore(connection);
                const adapter = DBConnection.getIdAdapter(connection);
                const data = await store.collection(collection).findOne({ [primaryKey]: { $in: [id, String(id), adapter.normalize(id)] } });
                return { exists: data != null, data };
            },
        };
    }

    private static excluded(path: string[], exclusions: string[]) {
        if (path.some(part => /^(password|passwd|secret|clientsecret|apikey|apikeypublic|authorization|cookie|setcookie|accesstoken|refreshtoken|authtoken|csrftoken|token|accesshash|refreshhash|csrfhash|usedrefreshhashes|credentialstate)(hash|salt|digest)?$/i.test(part.replace(/[_-]/g, "")))) return true;
        return exclusions.some(pattern => {
            const parts = pattern.replace(/\[(\d+|\*)\]/g, ".$1").split(".");
            return parts.length <= path.length && parts.every((part, index) => part === "*" || part === path[index]);
        });
    }

    /** Operator keys do not alter document paths, so $set/$and cannot bypass exclusions. */
    private static clean(value: any, exclusions: string[], path: string[] = [], seen = new Set<any>(), operatorArray = false,
        budget = new DataActivityBudget(256 * 1024), depth = 0): any {
        budget.add(value, depth);
        if (value === undefined) return null;
        if (value === null || typeof value !== "object") return typeof value === "bigint" ? String(value) : value;
        if (value instanceof Date) return new Date(value);
        if (value._bsontype === "ObjectId" || value._bsontype === "ObjectID") return String(value);
        if (seen.has(value)) throw new Error("Cyclic activity data.");
        seen.add(value);
        const result: any = Array.isArray(value) ? [] : Object.create(null);
        for (const key in value) {
            if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
            const child = value[key];
            const nextPath = key === "$elemMatch" ? [...path, "*"] : key.startsWith("$") || operatorArray ? path : [...path, ...key.split(".")];
            if (["$expr", "$where", "$function", "$accumulator"].includes(key)) { result[key] = "[omitted expression]"; continue; }
            if (["__proto__", "prototype", "constructor"].includes(key) || this.excluded(nextPath, exclusions)) continue;
            budget.add(key, depth + 1);
            if (key === "$rename" && child && typeof child === "object") {
                const rename: any = Object.create(null);
                for (const from in child) {
                    if (!Object.prototype.hasOwnProperty.call(child, from)) continue;
                    const to = child[from];
                    if (!this.excluded([...path, ...from.split(".")], exclusions) &&
                        !this.excluded([...path, ...String(to).split(".")], exclusions)) {
                        budget.check(to, depth + 1, new Set(), from);
                        rename[from] = to;
                    }
                }
                result[key] = rename;
            } else result[key] = this.clean(child, exclusions, nextPath, seen, ["$or", "$and", "$nor"].includes(key), budget, depth + 1);
        }
        seen.delete(value);
        return result;
    }

    private static recordName(value: any, fields: string[]) {
        const parts = fields.map(field => get(value, field)).filter(value => ["string", "number", "boolean"].includes(typeof value))
            .map(value => String(value).trim()).filter(Boolean);
        return parts.length ? parts.join(" ") : undefined;
    }

    private static async identity(input: DataActivityWrite): Promise<DataActivityContext> {
        const scoped = this.context.getStore() || {}, request = input.request || scoped.request;
        const auth = request?.auth;
        const base: DataActivityContext = {
            ...dataActivityProvenance(QueueExecutionContext.getContext().dataActivity),
            ...(auth ? { actor: { type: "user" as const, id: auth.session.subject }, user: { id: auth.session.subject },
                session: { id: auth.session.id, issuer: auth.session.issuer }, environment: auth.session.environment ?? undefined } : {}),
            ...scoped,
        };
        const resolved = await this.config().resolveContext?.(request, base);
        const context = { ...base, ...resolved };
        const runtime = ErrorHandler.getContext();
        const provenance = dataActivityProvenance(context);
        const job = runtime.job || context.queueJob;
        const jobText = (value: unknown) => typeof value === "string" ? value.slice(0, 256) || undefined : undefined;
        const queueJob = job?.id ? { id: String(job.id).slice(0, 256), jobclass: jobText(job.jobclass),
            worker: jobText(job.worker), attempt: Number.isSafeInteger(job.attempt) ? job.attempt : undefined } : undefined;
        if (provenance.apiFunction === undefined) provenance.apiFunction = dataActivityProvenance({ apiFunction: {
            scope: runtime.api?.scope, name: runtime.api?.function,
        } }).apiFunction;
        // Explicit projection prevents even accidental resolver/request spreads from persisting secrets.
        const identity = (value: any) => value?.id == null ? undefined : { id: String(value.id), ...(value.name == null ? {} : { name: String(value.name) }) };
        const actor = context.actor || (context.apiKey ? { type: "apiKey", ...identity(context.apiKey) } :
            context.user ? { type: "user", ...identity(context.user) } : { type: "unknown" });
        const source = input.source || context.source || (request ? { type: "http" as const, name: request.method } : { type: "model" as const });
        const fields: Record<string, unknown> = {};
        const reserved = new Set(["execution", "agent", "conversation", "ai", "tool", "apiFunction", "queueJob", "_id", "__proto__", "prototype", "constructor", "fields", "target", "version", "eventId", "timestamp", "operationId", "actor", "action", "model", "collection", "connection", "recordId", "recordName", "previousRecordName", "changes", "truncation", "operation", "user", "apiKey", "session", "application", "tenant", "environment", "requestId", "source"]);
        const fieldBudget = new DataActivityBudget(dataActivityLimits(this.config()).maxEventBytes);
        for (const key of this.config().contextFields || []) {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || reserved.has(key) || this.excluded([key], [])) continue;
            if (context.fields && Object.prototype.hasOwnProperty.call(context.fields, key)) {
                fieldBudget.check(context.fields[key], 0, new Set(), key);
                fields[key] = cloneDeep(context.fields[key]);
            }
        }
        return {
            ...provenance, queueJob,
            execution: provenance.execution || (provenance.agent ? { type: "agent", via: "agent" } : queueJob ? { type: "system", via: "job" }
                : context.user && !context.apiKey ? { type: "user", via: "http" } : { type: "unknown" }),
            fields,
            target: context.target,
            actor: { type: ["user", "apiKey", "system", "unknown"].includes(actor.type) ? actor.type as any : "unknown",
                ...(actor.id == null ? {} : { id: String(actor.id) }), ...(actor.name == null ? {} : { name: String(actor.name) }) },
            user: identity(context.user), apiKey: identity(context.apiKey),
            session: context.session?.id == null ? undefined : { id: String(context.session.id), issuer: context.session.issuer },
            application: context.application, tenant: context.tenant, environment: context.environment,
            requestId: context.requestId, operationId: context.operationId,
            source: source && { type: source.type, name: source.name, scope: source.scope },
        };
    }

    private static async report(target: Target | undefined, stage: string) {
        this.counters.failed++;
        // Never forward raw driver errors: they can contain the document or credentials.
        await this.context.run({ ...this.context.getStore(), internal: true }, async () => {
            try {
                await ErrorHandler.report(new Error("DataActivity capture failed."), { source: "dataActivity", metadata: {
                    stage, collection: target?.collection, connection: target?.connection,
                } });
            } catch { /* Reporting must not change a successful business write. */ }
        });
    }

    private static async append(target: Target, input: DataActivityWrite, identity: DataActivityContext, data: Partial<DataActivityRecord>) {
        const { fields, ...metadata } = identity;
        const event: DataActivityRecord = {
            ...fields, ...metadata, version: 1, eventId: randomUUID(), timestamp: new Date(),
            target: identity.target || target.options.target || "user",
            operationId: input.operationId || identity.operationId || randomUUID(), actor: identity.actor || { type: "unknown" },
            action: "operation", model: target.model, collection: target.collection, connection: target.connection,
            ...data,
        };
        const maxBytes = dataActivityLimits(target.options).maxEventBytes;
        try { new DataActivityBudget(maxBytes).check(event); }
        catch (error) {
            if (!(error instanceof DataActivityLimitError)) throw error;
            const omitted = [...(event.truncation?.omitted || [])];
            for (const key of ["changes", "recordName", "previousRecordName"] as const) {
                if (event[key] !== undefined) { omitted.push(key); delete event[key]; }
            }
            if (event.operation) {
                omitted.push("operation.filter");
                event.operation.filter = null;
                if (event.operation.update !== undefined) { omitted.push("operation.update"); delete event.operation.update; }
            }
            event.truncation = { reason: "eventLimit", omitted: [...new Set(omitted)] };
            // Never write a record exceeding the budget, even with oversized custom identity metadata.
            new DataActivityBudget(maxBytes).check(event);
        }
        if (target.options.shouldRecord?.(event, target.modelClass) !== false) await this.storeEvent(target, event);
    }

    private static async storeEvent(target: Target, event: DataActivityRecord) {
        let parent = this.writes.getStore();
        while (parent) {
            if (!parent.closed && (parent.target.id() == null || (event.recordId != null && String(parent.target.id()) === event.recordId)) &&
                parent.target.collection === target.collection && parent.target.connection === target.connection
                && parent.target.primaryKey === target.primaryKey) {
                parent.pending.push({ target, event });
                return;
            }
            parent = parent.parent;
        }
        const config = this.config();
        await this.context.run({ ...this.context.getStore(), internal: true }, async () => {
            const store = await DBConnection.getDocumentStore(config.connection || target.connection);
            await store.collection(config.collection || "data_activities").insertOne(event);
            this.counters.written++;
            if (event.truncation) this.counters[event.truncation.reason]++;
        });
    }

    private static async flush(state: WriteScope, ownId?: any) {
        for (const event of state.pending) {
            if (ownId != null && event.event.recordId === String(ownId)) continue;
            try { await this.storeEvent(event.target, event.event); }
            catch { await this.report(event.target, "commit"); }
        }
    }

    /** Sibling requests may overlap. Nested handlers writing their own parent are one logical operation. */
    private static watch(state: WriteScope, id: any) {
        const { connection, collection, primaryKey } = state.target;
        const key = JSON.stringify([connection, collection, primaryKey, String(id)]);
        const active = this.active.get(key) || new Set<WriteScope>();
        for (const other of active) {
            let ancestor = state.parent;
            while (ancestor && ancestor !== other) ancestor = ancestor.parent;
            if (!ancestor && !other.observed) state.overlap = other.overlap = true;
        }
        active.add(state);
        this.active.set(key, active);
        return () => {
            active.delete(state);
            if (!active.size) this.active.delete(key);
        };
    }

    /** Reject post-images containing edits outside this write, including writes from other processes. */
    private static matchesWrite(values: Record<string, any>, after: any, builder: any, changes: NonNullable<DataActivityRecord["changes"]>,
        exclusions: string[], maxBytes: number) {
        const revision = values.__builder?.revision;
        if (revision !== undefined && builder?.revision !== revision) return false;
        if (values.__builder?.updated_at instanceof Date && !isEqual(values.__builder.updated_at, builder?.updated_at)) return false;
        const verified = new Set<string>();
        const budget = new DataActivityBudget(maxBytes);
        for (const { path } of changes) {
            let length = path.length;
            while (length && !Object.prototype.hasOwnProperty.call(values, path.slice(0, length).join("."))) length--;
            if (!length) return false;
            const parts = path.slice(0, length).map(String), key = parts.join(".");
            if (verified.has(key)) continue;
            const value = values[key], persisted = get(after, parts);
            if (value !== persisted && !(value === undefined && persisted === null)
                && !isEqual(this.clean(value, exclusions, parts, new Set(), false, budget), persisted)) return false;
            verified.add(key);
        }
        return true;
    }

    static async track<T>(input: DataActivityWrite, write: () => Promise<T>): Promise<T> {
        if (this.context.getStore()?.internal) return write();
        let target: Target;
        try { target = this.target(input); }
        catch { await this.report(undefined, "configuration"); return write(); }
        const inherited = this.context.getStore();
        const scoped: ContextScope = {
            ...inherited, request: input.request || inherited?.request, source: input.source || inherited?.source,
            operationId: input.operationId || inherited?.operationId,
            requestId: inherited?.requestId,
        };
        const parent = this.writes.getStore();
        const parentSnapshot = !parent?.closed ? parent?.snapshot : undefined;
        if (parent) delete parent.snapshot;
        if (!target.enabled && input.setting === undefined) return this.context.run(scoped, write);
        scoped.operationId ||= randomUUID();
        if (input.request) scoped.requestId ||= randomUUID();
        const state: WriteScope = { target, parent: this.writes.getStore(), pending: [] };
        let release: (() => void) | undefined;
        try {
            const id = target.enabled ? target.id() : undefined;
            if (id != null) release = this.watch(state, id);
        } catch { await this.report(target, "prepare"); return this.context.run(scoped, write); }
        try { return await this.capture(input, write, state, scoped, parentSnapshot); }
        finally { release?.(); }
    }

    private static async capture<T>(input: DataActivityWrite, write: () => Promise<T>, state: WriteScope,
        scoped: ContextScope, parentSnapshot: WriteScope["snapshot"]): Promise<T> {
        const target = state.target;
        const limits = dataActivityLimits(target.options), exclusions = target.options.excludeFields || [];
        const policy = JSON.stringify([exclusions, limits.maxSnapshotBytes]);
        // Consume once: subsequent siblings must observe the changes made by earlier writes.
        let before: any, beforeExists = false, limited = false, identity: DataActivityContext = {}, capture = target.enabled;
        if (capture) {
            try {
                if (!input.before && parentSnapshot && target.id() != null && parentSnapshot.id === String(target.id())
                    && state.parent!.target.collection === target.collection && state.parent!.target.connection === target.connection
                    && state.parent!.target.primaryKey === target.primaryKey
                    && parentSnapshot.policy === policy) {
                    before = parentSnapshot.data;
                    beforeExists = parentSnapshot.exists;
                    limited = parentSnapshot.limited;
                } else {
                    let snapshot: { exists: boolean; data?: any; limited?: boolean };
                    if (input.before) {
                        const data = await input.before();
                        snapshot = { exists: data != null, data };
                    } else snapshot = await target.load(target.id());
                    beforeExists = snapshot.exists;
                    limited = !!snapshot.limited;
                    try { before = limited ? undefined : this.clean(snapshot.data, exclusions, [], new Set(), false, new DataActivityBudget(limits.maxSnapshotBytes)); }
                    catch (error) { if (!(error instanceof DataActivityLimitError)) throw error; limited = true; }
                }
                identity = await this.context.run(scoped, () => this.identity(input));
                if (target.id() != null) state.snapshot = { id: String(target.id()), data: before, exists: beforeExists, limited, policy };
            } catch { capture = false; await this.report(target, "prepare"); }
        }
        let result: T;
        try { result = await this.context.run(scoped, () => this.writes.run(state, write)); }
        catch (error) { state.closed = true; delete state.snapshot; await this.flush(state); throw error; }
        state.closed = true;
        delete state.snapshot;
        let id: any;
        try { id = target.id() ?? (result as any)?.[target.primaryKey]; }
        catch { await this.report(target, "commit"); await this.flush(state); return result; }
        if (!capture) {
            await this.flush(state, target.enabled ? undefined : id);
            return result;
        }
        let logged = false;
        if (capture) {
            try {
                if (id == null) throw new Error("Missing activity record ID.");
                const status = input.result?.();
                if (status?.matchedCount === 0 || status?.modifiedCount === 0 || status?.deletedCount === 0) {
                    await this.flush(state, id);
                    return result;
                }
                const afterSnapshot = await target.load(id), after = afterSnapshot.data;
                state.observed = true;
                // Missing/no-op writes and unsuccessful custom delete handlers are not changes.
                if (input.action === "save" && !afterSnapshot.exists) { await this.flush(state); return result; }
                if (input.action === "delete" && (!beforeExists || afterSnapshot.exists)) { await this.flush(state, id); return result; }
                limited ||= !!afterSnapshot.limited;
                let newData: any;
                try { newData = afterSnapshot.limited ? undefined : this.clean(after, exclusions, [], new Set(), false, new DataActivityBudget(limits.maxSnapshotBytes)); }
                catch (error) { if (!(error instanceof DataActivityLimitError)) throw error; limited = true; }
                const oldData = before;
                const action = !beforeExists ? "create" : !afterSnapshot.exists ? "delete" : "update";
                let changes: DataActivityRecord["changes"], truncation: DataActivityRecord["truncation"];
                const uncertain = input.revision ? after?.__builder?.revision !== input.revision : state.overlap;
                if (uncertain) truncation = { reason: "concurrentWrite", omitted: ["changes", "recordName", "previousRecordName"] };
                else if (limited) truncation = { reason: "snapshotLimit", omitted: ["changes", "recordName", "previousRecordName"] };
                else if (action === "update") {
                    try { changes = dataActivityChanges(oldData, newData, Math.max(1, target.options.textDiffThreshold ?? 1024), limits.maxChanges, limits.maxTextDiffLength, limits.maxEventBytes); }
                    catch (error) {
                        if (!(error instanceof DataActivityLimitError)) throw error;
                        truncation = error instanceof DataActivityEventLimitError
                            ? { reason: "eventLimit", omitted: ["changes"] }
                            : { reason: "changesLimit", omitted: ["changes"] };
                    }
                }
                if (changes && !changes.length) { await this.flush(state, id); return result; }
                if (changes && input.values) {
                    const values = input.values();
                    try {
                        if (values && !this.matchesWrite(values, newData, after?.__builder, changes, exclusions, limits.maxSnapshotBytes)) {
                            changes = undefined;
                            truncation = { reason: "concurrentWrite", omitted: ["changes", "recordName", "previousRecordName"] };
                        }
                    } catch (error) {
                        if (!(error instanceof DataActivityLimitError)) throw error;
                        changes = undefined;
                        limited = true;
                        truncation = { reason: "snapshotLimit", omitted: ["changes", "recordName", "previousRecordName"] };
                    }
                }
                const hideNames = limited || truncation?.reason === "concurrentWrite";
                const recordName = hideNames ? undefined : this.recordName(action === "delete" ? oldData : newData, target.options.nameFields || []);
                const oldName = hideNames ? undefined : this.recordName(oldData, target.options.nameFields || []);
                await this.append(target, input, identity, { action, recordId: String(id), recordName,
                    ...(action === "update" && oldName !== recordName ? { previousRecordName: oldName } : {}),
                    ...(changes ? { changes } : {}), ...(truncation ? { truncation } : {}) });
                logged = true;
            } catch { await this.report(target, "commit"); }
        }
        await this.flush(state, logged ? id : undefined);
        return result;
    }

    static async operation<T>(input: DataActivityWrite, method: string, filter: any, update: any, write: () => Promise<T>): Promise<T> {
        if (this.context.getStore()?.internal) return write();
        const parent = this.writes.getStore();
        if (parent) delete parent.snapshot;
        let target: Target;
        try { target = this.target(input); }
        catch { await this.report(undefined, "configuration"); return write(); }
        if (!target.enabled) return write();
        let filterId: string | undefined;
        let identity: DataActivityContext | undefined, cleanFilter: any, cleanUpdate: any, truncation: DataActivityRecord["truncation"];
        try {
            identity = await this.identity(input);
            const exclusions = target.options.excludeFields || [];
            if (method === "updateOneWhere" || method === "deleteOneWhere") {
                const value = Object.prototype.hasOwnProperty.call(filter ?? {}, target.primaryKey) ? filter[target.primaryKey] : undefined;
                const key = value && typeof value === "object" && Object.keys(value).length === 1
                    && Object.prototype.hasOwnProperty.call(value, "$eq") ? value.$eq : value;
                if (typeof key === "string" && key.length || Number.isFinite(key)) filterId = String(key);
                else if ((key?._bsontype === "ObjectId" || key?._bsontype === "ObjectID") && typeof key.toHexString === "function") {
                    filterId = key.toHexString();
                }
            }
            const budget = new DataActivityBudget(dataActivityLimits(target.options).maxSnapshotBytes);
            cleanFilter = method.startsWith("query.") ? {
                database: filter.database,
                query: filter.query.filter((clause: any) => typeof clause.column === "string" && !this.excluded(clause.column.split("."), exclusions))
                    .map((clause: any) => ({ type: clause.type, column: clause.column, operator: clause.operator,
                        value: this.clean(clause.value, exclusions, clause.column.split("."), new Set(), false, budget) })),
            } : this.clean(filter, exclusions, [], new Set(), false, budget);
            cleanUpdate = update === undefined ? undefined : this.clean(update, exclusions, [], new Set(), Array.isArray(update), budget);
        } catch (error) {
            if (identity && error instanceof DataActivityLimitError) {
                cleanFilter = null;
                cleanUpdate = undefined;
                truncation = { reason: "snapshotLimit", omitted: ["operation.filter", "operation.update"] };
            } else { identity = undefined; await this.report(target, "prepare"); }
        }
        const result: any = await write();
        if (identity) {
            try {
                const summary: Record<string, any> = {};
                if (method === "findOneAndUpdate" || method === "updateReturning") summary.matched = result != null;
                else for (const key of ["acknowledged", "insertedCount", "matchedCount", "modifiedCount", "deletedCount", "upsertedCount"]) {
                    if (typeof result?.[key] === "number" || typeof result?.[key] === "boolean") summary[key] = result[key];
                }
                let id = target.id();
                if (method === "findOneAndUpdate" || method === "updateReturning") id = result?.[target.primaryKey];
                else if (method === "updateOneWhere" || method === "deleteOneWhere") {
                    const changed = method === "updateOneWhere" ? result?.modifiedCount === 1 : result?.deletedCount === 1;
                    id = result?.acknowledged === false ? undefined : result?.upsertedId ?? (changed ? filterId : undefined);
                }
                await this.append(target, input, identity, { action: "operation", ...(id == null ? {} : { recordId: String(id) }),
                    operation: { method, filter: cleanFilter, ...(cleanUpdate === undefined ? {} : { update: cleanUpdate }), result: summary },
                    ...(truncation ? { truncation } : {}) });
            } catch { await this.report(target, "commit"); }
        }
        return result;
    }
}
