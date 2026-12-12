import { AsyncLocalStorage } from "async_hooks";

/** Server-owned attribution that follows queued work. Never populate from request payloads.
 * Consumers must reauthorize persisted identities before performing protected effects. */
export class QueueExecutionContext {
    private static storage = new AsyncLocalStorage<Record<string, unknown>>();
    private static drain = new AsyncLocalStorage<AbortSignal>();

    /** Cooperative worker shutdown; never serialized into child jobs or used as cancellation. */
    static get drainSignal(): AbortSignal | undefined {
        return this.drain.getStore();
    }

    static withDrainSignal<T>(signal: AbortSignal, callback: () => T): T {
        return this.drain.run(signal, callback);
    }

    static capture(): Record<string, unknown> | undefined {
        const value = this.storage.getStore();
        return value ? JSON.parse(JSON.stringify(value)) : undefined;
    }

    /** Read server-owned metadata without cloning the complete job context on every model write. */
    static getContext(): Readonly<Record<string, unknown>> {
        return this.storage.getStore() || {};
    }

    /** Scope trusted, already projected metadata without serializing an entire parent job. */
    static withMetadata<T>(metadata: Record<string, unknown>, callback: () => T): T {
        return this.storage.run({ ...this.storage.getStore(), ...metadata }, callback);
    }

    static run<T>(context: Record<string, unknown> | undefined, callback: () => T): T {
        return this.storage.run(context ? JSON.parse(JSON.stringify(context)) : {}, callback);
    }
}
