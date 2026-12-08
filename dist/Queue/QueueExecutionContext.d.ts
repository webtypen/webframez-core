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
    static run<T>(context: Record<string, unknown> | undefined, callback: () => T): T;
}
