import { DataActivity } from "../DataActivity/DataActivity";
import type { DataActivityWrite } from "../DataActivity/DataActivityTypes";
import { AsyncLocalStorage } from "async_hooks";
import { randomUUID } from "crypto";
import cloneDeep from "lodash/cloneDeep";
import { DBConnection } from "./DBConnection";
import type { Request } from "../Router/Request";

export type PersistenceModel = new (...args: any[]) => any;

export type PersistenceContext = {
    parent?: PersistenceContext;
    phase?: "prepare" | "write" | "committed";
    model: PersistenceModel;
    action: "save" | "delete";
    before: any | null;
    after: any | null;
    request?: Request;
    reason?: string;
    operationId: string;
    conditions: Record<string, any>;
    state: Map<unknown, any>;
    validate?: () => Promise<void>;
    activity?: DataActivityWrite;
};

export type PersistenceObserver = {
    matches(model: PersistenceModel): boolean;
    prepare(context: PersistenceContext): Promise<void>;
    committed(context: PersistenceContext): Promise<void>;
    failed?(context: PersistenceContext, error: unknown, persisted: boolean): Promise<void>;
    release?(context: PersistenceContext): Promise<void>;
};

type PersistenceInput = Omit<PersistenceContext, "operationId" | "conditions" | "state"> & { operationId?: string };

/** Optional, awaited domain hooks. Validation failures propagate to the caller. */
export class ModelPersistence {
    private static observers = new Set<PersistenceObserver>();
    private static scope = new AsyncLocalStorage<PersistenceContext>();
    private static validators = new WeakMap<PersistenceModel, (context: PersistenceContext) => Promise<void>>();

    static observe(observer: PersistenceObserver) {
        this.observers.add(observer);
        return () => this.observers.delete(observer);
    }

    static observes(model?: PersistenceModel) {
        return !!model && [...this.observers].some(observer => observer.matches(model));
    }

    static current() {
        return this.scope.getStore();
    }

    static snapshot<T>(value: T): T {
        return cloneDeep(value);
    }

    static async load(model: PersistenceModel, id: any) {
        if (id == null) return null;
        const instance = new model();
        const db = await DBConnection.getDocumentStore(instance.__connection);
        const adapter = DBConnection.getIdAdapter(instance.__connection);
        return db.collection(instance.__table).findOne({ [instance.__primaryKey || "_id"]: { $in: [id, String(id), adapter.normalize(id)] } });
    }

    /** Validate a final stored document without executing save hooks or writing data. */
    static registerValidation(model: PersistenceModel, validate: (context: PersistenceContext) => Promise<void>) {
        this.validators.set(model, validate);
    }

    static async validate(context: PersistenceContext) {
        if (context.validate) return context.validate();
        if (context.action === "delete" || !context.after) return;
        const registered = this.validators.get(context.model);
        if (registered) return registered(context);
        const { DataBuilder } = await import("../DataBuilder/DataBuilder");
        const instance = new context.model();
        const builder = new DataBuilder(instance.__connection).registerModelType(instance.__table, context.model);
        const type = builder.getType(instance.__table);
        if (!type) return;
        return this.validators.get(context.model)?.(context);
    }

    static async run<T>(input: PersistenceInput, write: (context: PersistenceContext) => Promise<T>): Promise<T> {
        const parent = this.current();
        const primaryKey = new input.model().__primaryKey || "_id";
        const sameRecord = parent?.model === input.model &&
            String(parent.after?.[primaryKey] ?? parent.before?.[primaryKey] ?? "") ===
            String(input.after?.[primaryKey] ?? input.before?.[primaryKey] ?? "");
        if (parent && parent.phase === "write" && sameRecord && parent.action === input.action) {
            if (input.after && parent.after) Object.assign(input.after, parent.after);
            return write(parent);
        }
        const context: PersistenceContext = {
            ...input, request: input.request ?? parent?.request, parent, phase: "prepare", operationId: input.operationId || randomUUID(),
            conditions: {}, state: new Map(),
        };
        const observers = [...this.observers].filter(observer => observer.matches(input.model));
        return this.scope.run(context, async () => {
            const started: PersistenceObserver[] = [];
            let persisted = false;
            try {
                for (const observer of observers) {
                    started.push(observer);
                    await observer.prepare(context);
                }
                await this.validate(context);
                context.phase = "write";
                const result = await DataActivity.track(context.activity ? { ...context.activity, operationId: context.activity.operationId || context.operationId } : {
                    model: input.model, action: input.action, request: context.request,
                    operationId: context.operationId, before: () => context.before, values: () => context.after,
                    id: () => context.after?.[primaryKey] ?? context.before?.[primaryKey],
                }, () => write(context));
                context.phase = "committed";
                persisted = true;
                for (const observer of observers) await observer.committed(context);
                return result;
            } catch (error) {
                for (const observer of started) await observer.failed?.(context, error, persisted);
                throw error;
            } finally {
                for (const observer of started.reverse()) await observer.release?.(context);
            }
        });
    }
}
