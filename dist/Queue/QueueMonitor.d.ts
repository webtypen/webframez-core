type Counter = "skipped" | "backedOff" | "coalesced" | "probeErrors" | "limited" | "empty" | "failed" | "retried" | "recovered" | "reviewRequired" | "probeTimeouts";
/** Per process, bounded, no job identifiers or payloads. Queue depth is queried only on demand. */
export declare class QueueMonitor {
    private static rows;
    private static row;
    static count(name: string, key: Counter): void;
    static probed(name: string, durationMs: number): void;
    /** Report actual domain admission once per due occurrence, independently of queue wait. */
    static schedulerDelay(name: string, delayMs: number): void;
    static settled(job: any, start: Date, status: string, retry?: boolean, empty?: boolean): void;
    static snapshot(): {
        [k: string]: {
            errorRate: number | null;
            averageMs: number | null;
            waitP95Ms: number | null;
            probeAverageMs: number | null;
            probeP95Ms: number | null;
            schedulerDelayP95Ms: number | null;
            skipped: number;
            backedOff: number;
            coalesced: number;
            probeErrors: number;
            limited: number;
            empty: number;
            failed: number;
            retried: number;
            recovered: number;
            reviewRequired: number;
            probeTimeouts: number;
            probes: number;
            probeMaxMs: number;
            scheduled: number;
            attempts: number;
            maxMs: number;
        };
    };
    static depth(now?: Date): Promise<any[]>;
}
export {};
