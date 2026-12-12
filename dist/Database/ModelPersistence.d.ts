import type { DataActivityWrite } from "../DataActivity/DataActivityTypes";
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
type PersistenceInput = Omit<PersistenceContext, "operationId" | "conditions" | "state"> & {
    operationId?: string;
};
/** Optional, awaited domain hooks. Validation failures propagate to the caller. */
export declare class ModelPersistence {
    private static observers;
    private static scope;
    private static validators;
    static observe(observer: PersistenceObserver): () => boolean;
    static observes(model?: PersistenceModel): boolean;
    static current(): PersistenceContext | undefined;
    static snapshot<T>(value: T): T;
    static load(model: PersistenceModel, id: any): Promise<any>;
    /** Validate a final stored document without executing save hooks or writing data. */
    static registerValidation(model: PersistenceModel, validate: (context: PersistenceContext) => Promise<void>): void;
    static validate(context: PersistenceContext): Promise<void>;
    static run<T>(input: PersistenceInput, write: (context: PersistenceContext) => Promise<T>): Promise<T>;
}
export {};
