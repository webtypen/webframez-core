type Owner = {
    worker: string;
    instance: string;
    pid: number;
    generation: string;
};
type Transfer = {
    sequence: number;
    from: Owner;
    to: Owner | null;
    requested_at: Date;
    resumed_at: Date | null;
};
/** Durable audit trail on queue_jobs. Written with the claim/result, never instead of them. */
export declare class QueueHandoff {
    static resume(history: Transfer[] | undefined, owner: Owner, now: Date): Transfer[];
    static release(history: Transfer[] | undefined, owner: Owner, now: Date): Transfer[];
}
export {};
