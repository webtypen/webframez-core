"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __rest = (this && this.__rest) || function (s, e) {
    var t = {};
    for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p) && e.indexOf(p) < 0)
        t[p] = s[p];
    if (s != null && typeof Object.getOwnPropertySymbols === "function")
        for (var i = 0, p = Object.getOwnPropertySymbols(s); i < p.length; i++) {
            if (e.indexOf(p[i]) < 0 && Object.prototype.propertyIsEnumerable.call(s, p[i]))
                t[p[i]] = s[p[i]];
        }
    return t;
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DataActivity = void 0;
const async_hooks_1 = require("async_hooks");
const crypto_1 = require("crypto");
const cloneDeep_1 = __importDefault(require("lodash/cloneDeep"));
const get_1 = __importDefault(require("lodash/get"));
const Config_1 = require("../Config");
const DBConnection_1 = require("../Database/DBConnection");
const ErrorHandler_1 = require("../ErrorHandling/ErrorHandler");
const QueueExecutionContext_1 = require("../Queue/QueueExecutionContext");
const DataActivityProvenance_1 = require("./DataActivityProvenance");
const DataActivityDiff_1 = require("./DataActivityDiff");
const DataActivityLimits_1 = require("./DataActivityLimits");
const defaultsExcluded = ["__builder", "__referenceRevision"];
function options(value) {
    return typeof value === "boolean" ? { enabled: value } : value || {};
}
/** Fail-open activity capture. It never changes a write's filter, validation or return value. */
class DataActivity {
    /** Opt driver Model subclasses with overriding write methods into passive capture. Register once at setup. */
    static instrumentModel(model) {
        if (this.instrumentedModels.has(model))
            return;
        this.instrumentedModels.add(model);
        for (const method of ["save", "update", "delete"]) {
            const descriptor = Object.getOwnPropertyDescriptor(model.prototype, method);
            if (typeof (descriptor === null || descriptor === void 0 ? void 0 : descriptor.value) !== "function")
                continue;
            const original = descriptor.value;
            Object.defineProperty(model.prototype, method, Object.assign(Object.assign({}, descriptor), { value: function (...args) {
                    return DataActivity.track({ model: this, action: method === "delete" ? "delete" : "save" }, () => original.apply(this, args));
                } }));
        }
        for (const method of ["create", "createMany", "updateOneWhere", "updateManyWhere", "updateReturning", "findOneAndUpdate", "deleteOneWhere", "deleteManyWhere"]) {
            const descriptor = Object.getOwnPropertyDescriptor(model, method);
            if (typeof (descriptor === null || descriptor === void 0 ? void 0 : descriptor.value) !== "function")
                continue;
            const original = descriptor.value;
            Object.defineProperty(model, method, Object.assign(Object.assign({}, descriptor), { value: function (...args) {
                    return __awaiter(this, void 0, void 0, function* () {
                        const instance = new this();
                        if (method === "create") {
                            let result;
                            return DataActivity.track({ model: instance, action: "save", id: () => { var _a, _b; return (_a = result === null || result === void 0 ? void 0 : result[instance.__primaryKey]) !== null && _a !== void 0 ? _a : (_b = args[0]) === null || _b === void 0 ? void 0 : _b[instance.__primaryKey]; } }, () => __awaiter(this, void 0, void 0, function* () { result = yield original.apply(this, args); return result; }));
                        }
                        return DataActivity.operation({ model: instance, action: method.startsWith("delete") ? "delete" : "save" }, method, method === "createMany" ? {} : args[0], method.startsWith("update") || method === "findOneAndUpdate" ? args[1] : undefined, () => original.apply(this, args));
                    });
                } }));
        }
    }
    static withContext(context, callback) {
        const merged = Object.assign(Object.assign({}, this.context.getStore()), context);
        const provenance = (0, DataActivityProvenance_1.dataActivityProvenance)(Object.assign(Object.assign({}, QueueExecutionContext_1.QueueExecutionContext.getContext().dataActivity), merged));
        return this.context.run(merged, () => Object.keys(provenance).length
            ? QueueExecutionContext_1.QueueExecutionContext.withMetadata({ dataActivity: provenance }, callback) : callback());
    }
    static withRequest(request, callback) {
        var _a;
        return this.context.run(Object.assign(Object.assign({}, this.context.getStore()), { request, requestId: ((_a = this.context.getStore()) === null || _a === void 0 ? void 0 : _a.requestId) || (0, crypto_1.randomUUID)() }), callback);
    }
    static config() {
        return Config_1.Config.get("dataActivity") || {};
    }
    static target(input) {
        var _a, _b, _c, _d, _e, _f, _g;
        const model = typeof input.model === "function" ? new input.model() : input.model;
        const config = this.config(), modelOptions = options(model === null || model === void 0 ? void 0 : model.__dataActivity), override = options(input.setting);
        const resolved = Object.assign(Object.assign(Object.assign({}, config), modelOptions), override);
        resolved.excludeFields = [...defaultsExcluded, ...(config.excludeFields || []), ...((model === null || model === void 0 ? void 0 : model.__hidden) || []),
            ...(modelOptions.excludeFields || []), ...(override.excludeFields || [])];
        const collection = (_b = (_a = input.collection) !== null && _a !== void 0 ? _a : model === null || model === void 0 ? void 0 : model.__table) !== null && _b !== void 0 ? _b : "";
        const connection = (_d = (_c = input.connection) !== null && _c !== void 0 ? _c : model === null || model === void 0 ? void 0 : model.__connection) !== null && _d !== void 0 ? _d : Config_1.Config.get("database.defaultConnection");
        const primaryKey = (_f = (_e = input.primaryKey) !== null && _e !== void 0 ? _e : model === null || model === void 0 ? void 0 : model.__primaryKey) !== null && _f !== void 0 ? _f : "_id";
        return {
            model: (_g = model === null || model === void 0 ? void 0 : model.constructor) === null || _g === void 0 ? void 0 : _g.name, collection, connection, primaryKey, options: resolved,
            enabled: !!resolved.enabled && collection !== (config.collection || "data_activities") && collection !== "data_activities",
            id: input.id || (() => model === null || model === void 0 ? void 0 : model[primaryKey]),
            load: (id) => __awaiter(this, void 0, void 0, function* () {
                if (id == null)
                    return { exists: false };
                if (input.load) {
                    const data = yield input.load(id);
                    return { exists: data != null, data };
                }
                if (config.readSnapshot)
                    return config.readSnapshot({ collection, connection, primaryKey, id,
                        maxBytes: (0, DataActivityLimits_1.dataActivityLimits)(resolved).maxSnapshotBytes });
                const store = yield DBConnection_1.DBConnection.getDocumentStore(connection);
                const adapter = DBConnection_1.DBConnection.getIdAdapter(connection);
                const data = yield store.collection(collection).findOne({ [primaryKey]: { $in: [id, String(id), adapter.normalize(id)] } });
                return { exists: data != null, data };
            }),
        };
    }
    static excluded(path, exclusions) {
        if (path.some(part => /^(password|passwd|secret|clientsecret|apikey|apikeypublic|authorization|cookie|setcookie|accesstoken|refreshtoken|authtoken|csrftoken|token|accesshash|refreshhash|csrfhash|usedrefreshhashes|credentialstate)(hash|salt|digest)?$/i.test(part.replace(/[_-]/g, ""))))
            return true;
        return exclusions.some(pattern => {
            const parts = pattern.replace(/\[(\d+|\*)\]/g, ".$1").split(".");
            return parts.length <= path.length && parts.every((part, index) => part === "*" || part === path[index]);
        });
    }
    /** Operator keys do not alter document paths, so $set/$and cannot bypass exclusions. */
    static clean(value, exclusions, path = [], seen = new Set(), operatorArray = false, budget = new DataActivityLimits_1.DataActivityBudget(256 * 1024), depth = 0) {
        budget.add(value, depth);
        if (value === undefined)
            return null;
        if (value === null || typeof value !== "object")
            return typeof value === "bigint" ? String(value) : value;
        if (value instanceof Date)
            return new Date(value);
        if (value._bsontype === "ObjectId" || value._bsontype === "ObjectID")
            return String(value);
        if (seen.has(value))
            throw new Error("Cyclic activity data.");
        seen.add(value);
        const result = Array.isArray(value) ? [] : Object.create(null);
        for (const key in value) {
            if (!Object.prototype.hasOwnProperty.call(value, key))
                continue;
            const child = value[key];
            const nextPath = key === "$elemMatch" ? [...path, "*"] : key.startsWith("$") || operatorArray ? path : [...path, ...key.split(".")];
            if (["$expr", "$where", "$function", "$accumulator"].includes(key)) {
                result[key] = "[omitted expression]";
                continue;
            }
            if (["__proto__", "prototype", "constructor"].includes(key) || this.excluded(nextPath, exclusions))
                continue;
            budget.add(key, depth + 1);
            if (key === "$rename" && child && typeof child === "object") {
                const rename = Object.create(null);
                for (const from in child) {
                    if (!Object.prototype.hasOwnProperty.call(child, from))
                        continue;
                    const to = child[from];
                    if (!this.excluded([...path, ...from.split(".")], exclusions) &&
                        !this.excluded([...path, ...String(to).split(".")], exclusions)) {
                        budget.check(to, depth + 1, new Set(), from);
                        rename[from] = to;
                    }
                }
                result[key] = rename;
            }
            else
                result[key] = this.clean(child, exclusions, nextPath, seen, ["$or", "$and", "$nor"].includes(key), budget, depth + 1);
        }
        seen.delete(value);
        return result;
    }
    static recordName(value, fields) {
        const parts = fields.map(field => (0, get_1.default)(value, field)).filter(value => ["string", "number", "boolean"].includes(typeof value))
            .map(value => String(value).trim()).filter(Boolean);
        return parts.length ? parts.join(" ") : undefined;
    }
    static identity(input) {
        var _a, _b, _c, _d, _e, _f;
        return __awaiter(this, void 0, void 0, function* () {
            const scoped = this.context.getStore() || {}, request = input.request || scoped.request;
            const auth = request === null || request === void 0 ? void 0 : request.auth;
            const base = Object.assign(Object.assign(Object.assign({}, (0, DataActivityProvenance_1.dataActivityProvenance)(QueueExecutionContext_1.QueueExecutionContext.getContext().dataActivity)), (auth ? { actor: { type: "user", id: auth.session.subject }, user: { id: auth.session.subject },
                session: { id: auth.session.id, issuer: auth.session.issuer }, environment: (_a = auth.session.environment) !== null && _a !== void 0 ? _a : undefined } : {})), scoped);
            const resolved = yield ((_c = (_b = this.config()).resolveContext) === null || _c === void 0 ? void 0 : _c.call(_b, request, base));
            const context = Object.assign(Object.assign({}, base), resolved);
            const runtime = ErrorHandler_1.ErrorHandler.getContext();
            const provenance = (0, DataActivityProvenance_1.dataActivityProvenance)(context);
            const job = runtime.job || context.queueJob;
            const jobText = (value) => typeof value === "string" ? value.slice(0, 256) || undefined : undefined;
            const queueJob = (job === null || job === void 0 ? void 0 : job.id) ? { id: String(job.id).slice(0, 256), jobclass: jobText(job.jobclass),
                worker: jobText(job.worker), attempt: Number.isSafeInteger(job.attempt) ? job.attempt : undefined } : undefined;
            if (provenance.apiFunction === undefined)
                provenance.apiFunction = (0, DataActivityProvenance_1.dataActivityProvenance)({ apiFunction: {
                        scope: (_d = runtime.api) === null || _d === void 0 ? void 0 : _d.scope, name: (_e = runtime.api) === null || _e === void 0 ? void 0 : _e.function,
                    } }).apiFunction;
            // Explicit projection prevents even accidental resolver/request spreads from persisting secrets.
            const identity = (value) => (value === null || value === void 0 ? void 0 : value.id) == null ? undefined : Object.assign({ id: String(value.id) }, (value.name == null ? {} : { name: String(value.name) }));
            const actor = context.actor || (context.apiKey ? Object.assign({ type: "apiKey" }, identity(context.apiKey)) :
                context.user ? Object.assign({ type: "user" }, identity(context.user)) : { type: "unknown" });
            const source = input.source || context.source || (request ? { type: "http", name: request.method } : { type: "model" });
            const fields = {};
            const reserved = new Set(["execution", "agent", "conversation", "ai", "tool", "apiFunction", "queueJob", "_id", "__proto__", "prototype", "constructor", "fields", "target", "version", "eventId", "timestamp", "operationId", "actor", "action", "model", "collection", "connection", "recordId", "recordName", "previousRecordName", "changes", "truncation", "operation", "user", "apiKey", "session", "application", "tenant", "environment", "requestId", "source"]);
            const fieldBudget = new DataActivityLimits_1.DataActivityBudget((0, DataActivityLimits_1.dataActivityLimits)(this.config()).maxEventBytes);
            for (const key of this.config().contextFields || []) {
                if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || reserved.has(key) || this.excluded([key], []))
                    continue;
                if (context.fields && Object.prototype.hasOwnProperty.call(context.fields, key)) {
                    fieldBudget.check(context.fields[key], 0, new Set(), key);
                    fields[key] = (0, cloneDeep_1.default)(context.fields[key]);
                }
            }
            return Object.assign(Object.assign({}, provenance), { queueJob, execution: provenance.execution || (provenance.agent ? { type: "agent", via: "agent" } : queueJob ? { type: "system", via: "job" }
                    : context.user && !context.apiKey ? { type: "user", via: "http" } : { type: "unknown" }), fields, target: context.target, actor: Object.assign(Object.assign({ type: ["user", "apiKey", "system", "unknown"].includes(actor.type) ? actor.type : "unknown" }, (actor.id == null ? {} : { id: String(actor.id) })), (actor.name == null ? {} : { name: String(actor.name) })), user: identity(context.user), apiKey: identity(context.apiKey), session: ((_f = context.session) === null || _f === void 0 ? void 0 : _f.id) == null ? undefined : { id: String(context.session.id), issuer: context.session.issuer }, application: context.application, tenant: context.tenant, environment: context.environment, requestId: context.requestId, operationId: context.operationId, source: source && { type: source.type, name: source.name, scope: source.scope } });
        });
    }
    static report(target, stage) {
        return __awaiter(this, void 0, void 0, function* () {
            // Never forward raw driver errors: they can contain the document or credentials.
            yield this.context.run(Object.assign(Object.assign({}, this.context.getStore()), { internal: true }), () => __awaiter(this, void 0, void 0, function* () {
                try {
                    yield ErrorHandler_1.ErrorHandler.report(new Error("DataActivity capture failed."), { source: "dataActivity", metadata: {
                            stage, collection: target === null || target === void 0 ? void 0 : target.collection, connection: target === null || target === void 0 ? void 0 : target.connection,
                        } });
                }
                catch ( /* Reporting must not change a successful business write. */_a) { /* Reporting must not change a successful business write. */ }
            }));
        });
    }
    static append(target, input, identity, data) {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            const { fields } = identity, metadata = __rest(identity, ["fields"]);
            const event = Object.assign(Object.assign(Object.assign(Object.assign({}, fields), metadata), { version: 1, eventId: (0, crypto_1.randomUUID)(), timestamp: new Date(), target: identity.target || target.options.target || "user", operationId: input.operationId || identity.operationId || (0, crypto_1.randomUUID)(), actor: identity.actor || { type: "unknown" }, action: "operation", model: target.model, collection: target.collection, connection: target.connection }), data);
            const maxBytes = (0, DataActivityLimits_1.dataActivityLimits)(target.options).maxEventBytes;
            try {
                new DataActivityLimits_1.DataActivityBudget(maxBytes).check(event);
            }
            catch (error) {
                if (!(error instanceof DataActivityLimits_1.DataActivityLimitError))
                    throw error;
                const omitted = [...(((_a = event.truncation) === null || _a === void 0 ? void 0 : _a.omitted) || [])];
                for (const key of ["changes", "recordName", "previousRecordName"]) {
                    if (event[key] !== undefined) {
                        omitted.push(key);
                        delete event[key];
                    }
                }
                if (event.operation) {
                    omitted.push("operation.filter");
                    event.operation.filter = null;
                    if (event.operation.update !== undefined) {
                        omitted.push("operation.update");
                        delete event.operation.update;
                    }
                }
                event.truncation = { reason: "eventLimit", omitted: [...new Set(omitted)] };
                // Never write a record exceeding the budget, even with oversized custom identity metadata.
                new DataActivityLimits_1.DataActivityBudget(maxBytes).check(event);
            }
            yield this.storeEvent(target, event);
        });
    }
    static storeEvent(target, event) {
        return __awaiter(this, void 0, void 0, function* () {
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
            yield this.context.run(Object.assign(Object.assign({}, this.context.getStore()), { internal: true }), () => __awaiter(this, void 0, void 0, function* () {
                const store = yield DBConnection_1.DBConnection.getDocumentStore(config.connection || target.connection);
                yield store.collection(config.collection || "data_activities").insertOne(event);
            }));
        });
    }
    static flush(state, ownId) {
        return __awaiter(this, void 0, void 0, function* () {
            for (const event of state.pending) {
                if (ownId != null && event.event.recordId === String(ownId))
                    continue;
                try {
                    yield this.storeEvent(event.target, event.event);
                }
                catch (_a) {
                    yield this.report(event.target, "commit");
                }
            }
        });
    }
    static track(input, write) {
        var _a, _b, _c;
        return __awaiter(this, void 0, void 0, function* () {
            if ((_a = this.context.getStore()) === null || _a === void 0 ? void 0 : _a.internal)
                return write();
            let target;
            try {
                target = this.target(input);
            }
            catch (_d) {
                yield this.report(undefined, "configuration");
                return write();
            }
            const inherited = this.context.getStore();
            const scoped = Object.assign(Object.assign({}, inherited), { request: input.request || (inherited === null || inherited === void 0 ? void 0 : inherited.request), source: input.source || (inherited === null || inherited === void 0 ? void 0 : inherited.source), operationId: input.operationId || (inherited === null || inherited === void 0 ? void 0 : inherited.operationId), requestId: inherited === null || inherited === void 0 ? void 0 : inherited.requestId });
            const parent = this.writes.getStore();
            const parentSnapshot = !(parent === null || parent === void 0 ? void 0 : parent.closed) ? parent === null || parent === void 0 ? void 0 : parent.snapshot : undefined;
            if (parent)
                delete parent.snapshot;
            if (!target.enabled && input.setting === undefined)
                return this.context.run(scoped, write);
            scoped.operationId || (scoped.operationId = (0, crypto_1.randomUUID)());
            if (input.request)
                scoped.requestId || (scoped.requestId = (0, crypto_1.randomUUID)());
            const state = { target, parent: this.writes.getStore(), pending: [] };
            const limits = (0, DataActivityLimits_1.dataActivityLimits)(target.options), exclusions = target.options.excludeFields || [];
            const policy = JSON.stringify([exclusions, limits.maxSnapshotBytes]);
            // Consume once: subsequent siblings must observe the changes made by earlier writes.
            let before, beforeExists = false, limited = false, identity = {}, capture = target.enabled;
            if (capture) {
                try {
                    if (!input.before && parentSnapshot && target.id() != null && parentSnapshot.id === String(target.id())
                        && state.parent.target.collection === target.collection && state.parent.target.connection === target.connection
                        && state.parent.target.primaryKey === target.primaryKey
                        && parentSnapshot.policy === policy) {
                        before = parentSnapshot.data;
                        beforeExists = parentSnapshot.exists;
                        limited = parentSnapshot.limited;
                    }
                    else {
                        let snapshot;
                        if (input.before) {
                            const data = yield input.before();
                            snapshot = { exists: data != null, data };
                        }
                        else
                            snapshot = yield target.load(target.id());
                        beforeExists = snapshot.exists;
                        limited = !!snapshot.limited;
                        try {
                            before = limited ? undefined : this.clean(snapshot.data, exclusions, [], new Set(), false, new DataActivityLimits_1.DataActivityBudget(limits.maxSnapshotBytes));
                        }
                        catch (error) {
                            if (!(error instanceof DataActivityLimits_1.DataActivityLimitError))
                                throw error;
                            limited = true;
                        }
                    }
                    identity = yield this.context.run(scoped, () => this.identity(input));
                    if (target.id() != null)
                        state.snapshot = { id: String(target.id()), data: before, exists: beforeExists, limited, policy };
                }
                catch (_e) {
                    capture = false;
                    yield this.report(target, "prepare");
                }
            }
            let result;
            try {
                result = yield this.context.run(scoped, () => this.writes.run(state, write));
            }
            catch (error) {
                state.closed = true;
                delete state.snapshot;
                yield this.flush(state);
                throw error;
            }
            state.closed = true;
            delete state.snapshot;
            const id = (_b = target.id()) !== null && _b !== void 0 ? _b : result === null || result === void 0 ? void 0 : result[target.primaryKey];
            if (!capture) {
                yield this.flush(state, target.enabled ? undefined : id);
                return result;
            }
            let logged = false;
            if (capture) {
                try {
                    if (id == null)
                        throw new Error("Missing activity record ID.");
                    const afterSnapshot = yield target.load(id), after = afterSnapshot.data;
                    // Missing/no-op writes and unsuccessful custom delete handlers are not changes.
                    if (input.action === "save" && !afterSnapshot.exists) {
                        yield this.flush(state);
                        return result;
                    }
                    if (input.action === "delete" && (!beforeExists || afterSnapshot.exists)) {
                        yield this.flush(state, id);
                        return result;
                    }
                    limited || (limited = !!afterSnapshot.limited);
                    let newData;
                    try {
                        newData = afterSnapshot.limited ? undefined : this.clean(after, exclusions, [], new Set(), false, new DataActivityLimits_1.DataActivityBudget(limits.maxSnapshotBytes));
                    }
                    catch (error) {
                        if (!(error instanceof DataActivityLimits_1.DataActivityLimitError))
                            throw error;
                        limited = true;
                    }
                    const oldData = before;
                    const action = !beforeExists ? "create" : !afterSnapshot.exists ? "delete" : "update";
                    let changes, truncation;
                    if (limited)
                        truncation = { reason: "snapshotLimit", omitted: ["changes", "recordName", "previousRecordName"] };
                    else if (action === "update") {
                        try {
                            changes = (0, DataActivityDiff_1.dataActivityChanges)(oldData, newData, Math.max(1, (_c = target.options.textDiffThreshold) !== null && _c !== void 0 ? _c : 1024), limits.maxChanges, limits.maxTextDiffLength);
                        }
                        catch (error) {
                            if (!(error instanceof DataActivityLimits_1.DataActivityLimitError))
                                throw error;
                            truncation = { reason: "changesLimit", omitted: ["changes"] };
                        }
                    }
                    if (changes && !changes.length) {
                        yield this.flush(state, id);
                        return result;
                    }
                    const recordName = limited ? undefined : this.recordName(action === "delete" ? oldData : newData, target.options.nameFields || []);
                    const oldName = limited ? undefined : this.recordName(oldData, target.options.nameFields || []);
                    yield this.append(target, input, identity, Object.assign(Object.assign(Object.assign({ action, recordId: String(id), recordName }, (action === "update" && oldName !== recordName ? { previousRecordName: oldName } : {})), (changes ? { changes } : {})), (truncation ? { truncation } : {})));
                    logged = true;
                }
                catch (_f) {
                    yield this.report(target, "commit");
                }
            }
            yield this.flush(state, logged ? id : undefined);
            return result;
        });
    }
    static operation(input, method, filter, update, write) {
        var _a, _b;
        return __awaiter(this, void 0, void 0, function* () {
            if ((_a = this.context.getStore()) === null || _a === void 0 ? void 0 : _a.internal)
                return write();
            const parent = this.writes.getStore();
            if (parent)
                delete parent.snapshot;
            let target;
            try {
                target = this.target(input);
            }
            catch (_c) {
                yield this.report(undefined, "configuration");
                return write();
            }
            if (!target.enabled)
                return write();
            let identity, cleanFilter, cleanUpdate, truncation;
            try {
                identity = yield this.identity(input);
                const exclusions = target.options.excludeFields || [];
                const budget = new DataActivityLimits_1.DataActivityBudget((0, DataActivityLimits_1.dataActivityLimits)(target.options).maxSnapshotBytes);
                cleanFilter = method.startsWith("query.") ? {
                    database: filter.database,
                    query: filter.query.filter((clause) => typeof clause.column === "string" && !this.excluded(clause.column.split("."), exclusions))
                        .map((clause) => ({ type: clause.type, column: clause.column, operator: clause.operator,
                        value: this.clean(clause.value, exclusions, clause.column.split("."), new Set(), false, budget) })),
                } : this.clean(filter, exclusions, [], new Set(), false, budget);
                cleanUpdate = update === undefined ? undefined : this.clean(update, exclusions, [], new Set(), Array.isArray(update), budget);
            }
            catch (error) {
                if (identity && error instanceof DataActivityLimits_1.DataActivityLimitError) {
                    cleanFilter = null;
                    cleanUpdate = undefined;
                    truncation = { reason: "snapshotLimit", omitted: ["operation.filter", "operation.update"] };
                }
                else {
                    identity = undefined;
                    yield this.report(target, "prepare");
                }
            }
            const result = yield write();
            if (identity) {
                try {
                    const summary = {};
                    if (method === "findOneAndUpdate" || method === "updateReturning")
                        summary.matched = result != null;
                    else
                        for (const key of ["acknowledged", "insertedCount", "matchedCount", "modifiedCount", "deletedCount", "upsertedCount"]) {
                            if (typeof (result === null || result === void 0 ? void 0 : result[key]) === "number" || typeof (result === null || result === void 0 ? void 0 : result[key]) === "boolean")
                                summary[key] = result[key];
                        }
                    const id = method === "findOneAndUpdate" || method === "updateReturning" ? result === null || result === void 0 ? void 0 : result[target.primaryKey] : (_b = result === null || result === void 0 ? void 0 : result.upsertedId) !== null && _b !== void 0 ? _b : target.id();
                    yield this.append(target, input, identity, Object.assign(Object.assign(Object.assign({ action: "operation" }, (id == null ? {} : { recordId: String(id) })), { operation: Object.assign(Object.assign({ method, filter: cleanFilter }, (cleanUpdate === undefined ? {} : { update: cleanUpdate })), { result: summary }) }), (truncation ? { truncation } : {})));
                }
                catch (_d) {
                    yield this.report(target, "commit");
                }
            }
            return result;
        });
    }
}
exports.DataActivity = DataActivity;
DataActivity.context = new async_hooks_1.AsyncLocalStorage();
DataActivity.writes = new async_hooks_1.AsyncLocalStorage();
DataActivity.instrumentedModels = new WeakSet();
