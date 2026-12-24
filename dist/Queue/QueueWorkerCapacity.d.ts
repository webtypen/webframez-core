/** Limits admission of new jobs; never interrupts handlers already running. */
export interface QueuePoolOptions {
    concurrency?: number;
    reservedSlots?: Record<string, number>;
    maxLoadPerCpu?: number;
    maxMemoryMB?: number;
}
export declare class QueueWorkerCapacity {
    static validate(options: QueuePoolOptions & {
        minIdleMs?: number;
        maxIdleMs?: number;
        leaseSeconds?: number;
    }): void;
    static slots(options: QueuePoolOptions, classes?: readonly string[] | null): (string | undefined)[];
    static available(options: {
        maxLoadPerCpu?: number;
        maxMemoryMB?: number;
    }): boolean;
}
