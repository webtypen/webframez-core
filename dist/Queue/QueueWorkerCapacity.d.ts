/** Limits admission of new jobs; never interrupts handlers already running. */
export declare class QueueWorkerCapacity {
    static validate(options: {
        concurrency?: number;
        maxLoadPerCpu?: number;
        maxMemoryMB?: number;
    }): void;
    static available(options: {
        maxLoadPerCpu?: number;
        maxMemoryMB?: number;
    }): boolean;
}
