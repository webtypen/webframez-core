import os from "os";

/** Limits admission of new jobs; never interrupts handlers already running. */
export class QueueWorkerCapacity {
    static validate(options: { concurrency?: number; maxLoadPerCpu?: number; maxMemoryMB?: number }) {
        const concurrency = options.concurrency ?? 1;
        if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
            throw new Error("Queue concurrency must be an integer between 1 and 32.");
        }
        for (const limit of [options.maxLoadPerCpu, options.maxMemoryMB]) {
            if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
                throw new Error("Queue resource limits must be positive finite numbers.");
            }
        }
    }

    static available(options: { maxLoadPerCpu?: number; maxMemoryMB?: number }) {
        if (options.maxMemoryMB !== undefined && process.memoryUsage().rss >= options.maxMemoryMB * 1024 * 1024) return false;
        if (options.maxLoadPerCpu !== undefined && os.loadavg()[0] / Math.max(1, os.cpus().length) >= options.maxLoadPerCpu) return false;
        return true;
    }
}
