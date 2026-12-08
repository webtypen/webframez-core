type Owner = { worker: string; instance: string; pid: number; generation: string };
type Transfer = { sequence: number; from: Owner; to: Owner | null; requested_at: Date; resumed_at: Date | null };

/** Durable audit trail on queue_jobs. Written with the claim/result, never instead of them. */
export class QueueHandoff {
    static resume(history: Transfer[] = [], owner: Owner, now: Date): Transfer[] {
        return history.map((entry, index) => index === history.length - 1 && !entry.to
            ? { ...entry, to: owner, resumed_at: now } : entry);
    }

    static release(history: Transfer[] = [], owner: Owner, now: Date): Transfer[] {
        return [...history, { sequence: history.length + 1, from: owner, to: null, requested_at: now, resumed_at: null }];
    }
}
