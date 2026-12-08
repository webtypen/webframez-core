"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.QueueWorkerCapacity = void 0;
const os_1 = __importDefault(require("os"));
/** Limits admission of new jobs; never interrupts handlers already running. */
class QueueWorkerCapacity {
    static validate(options) {
        var _a;
        const concurrency = (_a = options.concurrency) !== null && _a !== void 0 ? _a : 1;
        if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
            throw new Error("Queue concurrency must be an integer between 1 and 32.");
        }
        for (const limit of [options.maxLoadPerCpu, options.maxMemoryMB]) {
            if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
                throw new Error("Queue resource limits must be positive finite numbers.");
            }
        }
    }
    static available(options) {
        if (options.maxMemoryMB !== undefined && process.memoryUsage().rss >= options.maxMemoryMB * 1024 * 1024)
            return false;
        if (options.maxLoadPerCpu !== undefined && os_1.default.loadavg()[0] / Math.max(1, os_1.default.cpus().length) >= options.maxLoadPerCpu)
            return false;
        return true;
    }
}
exports.QueueWorkerCapacity = QueueWorkerCapacity;
