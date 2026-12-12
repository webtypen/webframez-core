"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.QueueExecutionContext = void 0;
const async_hooks_1 = require("async_hooks");
/** Server-owned attribution that follows queued work. Never populate from request payloads.
 * Consumers must reauthorize persisted identities before performing protected effects. */
class QueueExecutionContext {
    /** Cooperative worker shutdown; never serialized into child jobs or used as cancellation. */
    static get drainSignal() {
        return this.drain.getStore();
    }
    static withDrainSignal(signal, callback) {
        return this.drain.run(signal, callback);
    }
    static capture() {
        const value = this.storage.getStore();
        return value ? JSON.parse(JSON.stringify(value)) : undefined;
    }
    /** Read server-owned metadata without cloning the complete job context on every model write. */
    static getContext() {
        return this.storage.getStore() || {};
    }
    /** Scope trusted, already projected metadata without serializing an entire parent job. */
    static withMetadata(metadata, callback) {
        return this.storage.run(Object.assign(Object.assign({}, this.storage.getStore()), metadata), callback);
    }
    static run(context, callback) {
        return this.storage.run(context ? JSON.parse(JSON.stringify(context)) : {}, callback);
    }
}
exports.QueueExecutionContext = QueueExecutionContext;
QueueExecutionContext.storage = new async_hooks_1.AsyncLocalStorage();
QueueExecutionContext.drain = new async_hooks_1.AsyncLocalStorage();
