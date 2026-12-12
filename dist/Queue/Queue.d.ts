/// <reference types="node" />
/** Embedded worker for applications whose database must stay in one process (e.g. DuckDB).
 * Uses the same queue_jobs records and BaseQueueJob handlers as console workers. */
export declare class Queue {
    private static timer;
    private static running;
    private static controller;
    private static readonly polls;
    private static worker;
    private static collection;
    static enqueue(jobclass: string, props?: Record<string, any>): Promise<any>;
    static start(jobclasses: string[], intervalMs?: number): void;
    static stop(): Promise<void>;
    /** Independent bounded worker pool. Draining stops claims and lets active jobs finish. */
    static createWorker(jobclasses: string[], options?: {
        concurrency?: number;
        intervalMs?: number;
        maxLoadPerCpu?: number;
        maxMemoryMB?: number;
    }): {
        stop: ({ drain: graceful }?: {
            drain?: boolean | undefined;
        }) => Promise<void>;
    };
    private static recoverExpiredJobs;
    static runOnce(jobclasses: string[], signal?: AbortSignal): Promise<void>;
}
