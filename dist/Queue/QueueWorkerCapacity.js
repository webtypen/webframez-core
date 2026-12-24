"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.QueueWorkerCapacity = void 0;
const os_1 = __importDefault(require("os"));
class QueueWorkerCapacity {
    static validate(options) {
        var _a, _b, _c;
        const concurrency = (_a = options.concurrency) !== null && _a !== void 0 ? _a : 1;
        if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
            throw new Error("Queue concurrency must be an integer between 1 and 32.");
        }
        if (options.leaseSeconds !== undefined && (!Number.isSafeInteger(options.leaseSeconds)
            || options.leaseSeconds < 3 || options.leaseSeconds > 86400)) {
            throw new Error("Queue leaseSeconds must be an integer between 3 and 86400.");
        }
        if (options.reservedSlots !== undefined) {
            const slots = options.reservedSlots;
            if (!slots || typeof slots !== "object" || Array.isArray(slots)
                || Object.entries(slots).some(([name, count]) => !name.trim() || !Number.isSafeInteger(count) || count < 1)
                || Object.values(slots).reduce((sum, count) => sum + count, 0) > concurrency) {
                throw new Error("Invalid queue reservedSlots for this concurrency.");
            }
        }
        const max = (_b = options.maxIdleMs) !== null && _b !== void 0 ? _b : 1000;
        const min = (_c = options.minIdleMs) !== null && _c !== void 0 ? _c : Math.min(250, max);
        if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 10 || min > max || max > 60000) {
            throw new Error("Queue idle intervals must be ordered integers between 10 and 60000 ms.");
        }
        for (const limit of [options.maxLoadPerCpu, options.maxMemoryMB]) {
            if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
                throw new Error("Queue resource limits must be positive finite numbers.");
            }
        }
    }
    static slots(options, classes) {
        var _a, _b;
        this.validate(options);
        const reserved = options.reservedSlots || {};
        const plan = [];
        for (const [name, count] of Object.entries(reserved)) {
            if ((classes === null || classes === void 0 ? void 0 : classes.length) && !classes.includes(name))
                throw new Error("Reserved queue class is not routed to this worker: " + name);
            for (let i = 0; i < count; i++)
                plan.push(name);
        }
        if (plan.length === ((_a = options.concurrency) !== null && _a !== void 0 ? _a : 1) && (!(classes === null || classes === void 0 ? void 0 : classes.length) || classes.some(name => !plan.includes(name)))) {
            throw new Error("Queue reservedSlots must leave capacity for other classes.");
        }
        while (plan.length < ((_b = options.concurrency) !== null && _b !== void 0 ? _b : 1))
            plan.push(undefined);
        return plan;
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
