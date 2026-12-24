import os from "os";

/** Limits admission of new jobs; never interrupts handlers already running. */
export interface QueuePoolOptions {
    concurrency?: number;
    reservedSlots?: Record<string, number>;
    maxLoadPerCpu?: number;
    maxMemoryMB?: number;
}

export class QueueWorkerCapacity {
    static validate(options: QueuePoolOptions & { minIdleMs?: number; maxIdleMs?: number; leaseSeconds?: number }) {
        const concurrency = options.concurrency ?? 1;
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
        const max = options.maxIdleMs ?? 1000;
        const min = options.minIdleMs ?? Math.min(250, max);
        if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 10 || min > max || max > 60000) {
            throw new Error("Queue idle intervals must be ordered integers between 10 and 60000 ms.");
        }
        for (const limit of [options.maxLoadPerCpu, options.maxMemoryMB]) {
            if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
                throw new Error("Queue resource limits must be positive finite numbers.");
            }
        }
    }

    static slots(options: QueuePoolOptions, classes?: readonly string[] | null): (string | undefined)[] {
        this.validate(options);
        const reserved = options.reservedSlots || {};
        const plan: (string | undefined)[] = [];
        for (const [name, count] of Object.entries(reserved)) {
            if (classes?.length && !classes.includes(name)) throw new Error("Reserved queue class is not routed to this worker: " + name);
            for (let i = 0; i < count; i++) plan.push(name);
        }
        if (plan.length === (options.concurrency ?? 1) && (!classes?.length || classes.some(name => !plan.includes(name)))) {
            throw new Error("Queue reservedSlots must leave capacity for other classes.");
        }
        while (plan.length < (options.concurrency ?? 1)) plan.push(undefined);
        return plan;
    }

    static available(options: { maxLoadPerCpu?: number; maxMemoryMB?: number }) {
        if (options.maxMemoryMB !== undefined && process.memoryUsage().rss >= options.maxMemoryMB * 1024 * 1024) return false;
        if (options.maxLoadPerCpu !== undefined && os.loadavg()[0] / Math.max(1, os.cpus().length) >= options.maxLoadPerCpu) return false;
        return true;
    }
}
