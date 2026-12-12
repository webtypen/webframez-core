/// <reference types="node" />
/** Server-owned attribution that follows queued work. Never populate from request payloads.
 * Consumers must reauthorize persisted identities before performing protected effects. */
export declare class QueueExecutionContext {
    private static storage;
    private static drain;
    /** Cooperative worker shutdown; never serialized into child jobs or used as cancellation. */
    static get drainSignal(): AbortSignal | undefined;
    static withDrainSignal<T>(signal: AbortSignal, callback: () => T): T;
    static capture(): Record<string, unknown> | undefined;
    /** Read server-owned metadata without cloning the complete job context on every model write. */
    static getContext(): Readonly<Record<string, unknown>>;
    /** Scope trusted, already projected metadata without serializing an entire parent job. */
    static withMetadata<T>(metadata: Record<string, unknown>, callback: () => T): T;
    static run<T>(context: Record<string, unknown> | undefined, callback: () => T): T;
}
