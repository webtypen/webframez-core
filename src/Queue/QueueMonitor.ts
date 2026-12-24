import { pressure } from "../Hooks/QueuePressure";
import { queueOptions, requiresManagedRecovery } from "./QueuePolicy";
import { Config } from "../Config";
import { DBConnection } from "../Database/DBConnection";

type Counter = "skipped" | "backedOff" | "coalesced" | "probeErrors" | "limited" | "empty" | "failed" | "retried"
    | "recovered" | "reviewRequired" | "probeTimeouts";

function initial() {
    return { skipped: 0, backedOff: 0, coalesced: 0, probeErrors: 0, limited: 0, empty: 0, failed: 0, retried: 0,
        recovered: 0, reviewRequired: 0, probeTimeouts: 0, probes: 0, probeTotalMs: 0, probeMaxMs: 0,
        durations: [] as number[], delays: [] as number[], scheduled: 0,
        attempts: 0, totalMs: 0, maxMs: 0, waits: [] as number[] };
}

function sample(values: number[], value: number) {
    if (values.length === 256) values.shift();
    values.push(value);
}

function percentile95(values: number[]) {
    return values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] : null;
}

/** Per process, bounded, no job identifiers or payloads. Queue depth is queried only on demand. */
export class QueueMonitor {
    private static rows = new Map<string, ReturnType<typeof initial>>();

    private static row(name: string) {
        if (!this.rows.has(name) && this.rows.size >= 128) name = "other";
        if (!this.rows.has(name)) this.rows.set(name, initial());
        return this.rows.get(name)!;
    }

    static count(name: string, key: Counter) {
        if (key !== "failed" && key !== "retried") pressure(key);
        if (Config.get("queue.monitoring") === true) this.row(name)[key]++;
    }

    static probed(name: string, durationMs: number) {
        pressure("probe", durationMs);
        if (Config.get("queue.monitoring") !== true) return;
        const row = this.row(name);
        row.probes++;
        row.probeTotalMs += durationMs;
        row.probeMaxMs = Math.max(row.probeMaxMs, durationMs);
        sample(row.durations, durationMs);
    }

    /** Report actual domain admission once per due occurrence, independently of queue wait. */
    static schedulerDelay(name: string, delayMs: number) {
        if (Config.get("queue.monitoring") !== true || !Number.isFinite(delayMs)) return;
        const row = this.row(name);
        row.scheduled++;
        sample(row.delays, Math.max(0, delayMs));
    }

    static settled(job: any, start: Date, status: string, retry = false, empty = false) {
        if (empty) pressure("empty");
        if (Config.get("queue.monitoring") !== true) return;
        const row = this.row(job.jobclass);
        const ms = Math.max(0, Date.now() - +start);
        row.totalMs += ms;
        row.maxMs = Math.max(row.maxMs, ms);
        if (retry) row.retried++;
        if (status === "failed" || retry) row.failed++;
        if (empty) row.empty++;
        const ready = Math.max(+new Date(job.created_at), +new Date(job.not_before || 0));
        if (Number.isFinite(ready) && ready <= +start) {
            sample(row.waits, +start - ready);
        }
        row.attempts++;
    }

    static snapshot() {
        return Object.fromEntries([...this.rows].map(([name, { waits, totalMs, durations, delays, probeTotalMs, ...row }]) => [name, {
            ...row, errorRate: row.attempts ? row.failed / row.attempts : null,
            averageMs: row.attempts ? Math.round(totalMs / row.attempts) : null,
            waitP95Ms: percentile95(waits),
            probeAverageMs: row.probes ? Math.round(probeTotalMs / row.probes * 100) / 100 : null,
            probeP95Ms: percentile95(durations), schedulerDelayP95Ms: percentile95(delays),
        }]));
    }

    static async depth(now = new Date()) {
        const jobs = (await DBConnection.getDocumentStore()).collection("queue_jobs");
        const running = { $eq: ["$status", "running"] };
        const pending = { $eq: ["$status", "pending"] };
        const due = { $ifNull: ["$not_before", "$created_at"] };
        const ready = { $and: [pending, { $lte: [due, now] }] };
        const expires = { $cond: ["$embedded_queue", "$lease_until", "$queue_lease.expires"] };
        const active = { status: { $in: ["pending", "running"] } };
        const match = requiresManagedRecovery()
            ? { $or: [active, { "queue_review.requested_at": { $exists: true } }] } : active;
        const rows = await jobs.aggregate([
            { $match: match },
            { $group: { _id: "$jobclass",
                running: { $sum: { $cond: [running, 1, 0] } },
                pending: { $sum: { $cond: [pending, 1, 0] } },
                delayed: { $sum: { $cond: [{ $and: [pending, { $gt: ["$not_before", now] }] }, 1, 0] } },
                oldestReadyAt: { $min: { $cond: [ready, { $max: ["$created_at", due] }, null] } },
                oldestRunningAt: { $min: { $cond: [running, "$started_at", null] } },
                occupiedSlots: { $sum: { $cond: [{ $and: [running, "$queue_slot"] }, 1, 0] } },
                awaitingReview: { $sum: { $cond: ["$queue_review.requested_at", 1, 0] } },
                expiredLeases: { $sum: { $cond: [{ $and: [running, expires, { $lte: [expires, now] }] }, 1, 0] } },
            } },
            { $sort: { _id: 1 } },
        ], { maxTimeMS: 3000 }).toArray();
        const age = (date: Date | null) => date ? Math.max(0, +now - +date) : null;
        return rows.map(({ oldestReadyAt, oldestRunningAt, ...row }) => {
            const classLimit = queueOptions(row._id).concurrency ?? null;
            return { ...row, oldestReadyMs: age(oldestReadyAt), oldestRunningMs: age(oldestRunningAt), classLimit,
                blockedByLimit: row.pending > row.delayed && classLimit !== null && row.occupiedSlots >= classLimit };
        });
    }
}
