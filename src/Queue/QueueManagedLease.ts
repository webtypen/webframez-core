import { randomUUID } from "crypto";
import { hostname } from "os";
import type { DocumentCollection } from "../Database/DatabaseAdapter";
import { QueueMonitor } from "./QueueMonitor";
import { queueOptions, queueOutcome } from "./QueuePolicy";

interface ManagedLease {
    token: string;
    host: string;
    pid: number;
    expires: Date;
    recovery: "manual" | "retry";
    started: boolean;
}

export function managedClaim(jobclass: string, seconds?: number) {
    if (!seconds) return {};
    const recovery = queueOptions(jobclass).recovery;
    if (!recovery) return {};
    return { queue_lease: {
        token: randomUUID(), host: hostname(), pid: process.pid, expires: new Date(Date.now() + seconds * 1000),
        recovery, started: false,
    } };
}

function confirmedExit(lease: ManagedLease) {
    if (lease.host !== hostname() || !Number.isSafeInteger(lease.pid) || lease.pid <= 0) return false;
    try {
        process.kill(lease.pid, 0);
        return false;
    } catch (error: any) {
        return error?.code === "ESRCH";
    }
}

/** Inspect one bounded batch. Ownership and expiry are checked again in the write.
 * Never revive an unknown owner on another machine after handler admission. */
export async function recoverManagedJobs(jobs: DocumentCollection, worker: string, now = new Date()) {
    const filter = { worker, status: "running", embedded_queue: false, "queue_lease.expires": { $lte: now } };
    const rows = await jobs.find(filter, { maxTimeMS: 3000, projection: {
        _id: 1, jobclass: 1, queue_lease: 1, queue_recoveries: 1, notification_queue_job: 1,
    } }).limit(50).toArray();
    for (const row of rows) {
        const lease: ManagedLease = row.queue_lease;
        if (!lease?.token) continue;
        const policy = queueOptions(row.jobclass);
        const retry = policy.recovery === "retry" && lease.recovery === "retry"
            && !row.notification_queue_job && (row.queue_recoveries || 0) < (policy.maxRecoveries ?? 1)
            && (lease.started === false || confirmedExit(lease));
        const values = retry
            ? { status: "pending", started_at: null, ended_at: null, not_before: now, recovered: true }
            : review(lease.token, "lease_expired", now);
        // Keep the active/waiting key through retries and manual review. Other keys can use the slot.
        const result = await jobs.updateOne({ ...filter, _id: row._id, "queue_lease.token": lease.token,
            "queue_lease.started": lease.started }, {
            $set: { ...values, ...(lease.started ? { "executions.0.status": "interrupted", "executions.0.ended_at": now } : {}) },
            $unset: { queue_lease: "", queue_slot: "", queue_expires_at: "" }, $inc: { queue_recoveries: 1 },
        });
        if (result.matchedCount) QueueMonitor.count(row.jobclass, retry ? "recovered" : "reviewRequired");
    }
}

function review(token: string, reason: "lease_expired" | "acknowledgement", now: Date) {
    return { status: "failed", ended_at: now, queue_review: { token, reason, requested_at: now } };
}

/** Used after an operator has verified external effects. A stale review cannot affect a newer attempt. */
export async function resolveQueueReview(jobs: DocumentCollection, id: unknown, token: string, outcome: "finished" | "failed" | "pending") {
    if (!token || typeof token !== "string" || !["finished", "failed", "pending"].includes(outcome)) throw Error("Invalid queue review.");
    const filter = { _id: id, status: "failed", "queue_review.token": token };
    const job = await jobs.findOne(filter);
    if (!job) return false;
    const update = queueOutcome(job, outcome === "pending"
        ? { status: outcome, not_before: null, started_at: null, ended_at: null }
        : { status: outcome, ended_at: new Date() });
    const result = await jobs.updateOne(filter, { ...update, $unset: { ...update.$unset, queue_review: "" } });
    return result.matchedCount === 1;
}

/** A handler cannot extend a lost lease or acknowledge a successor's delivery. */
export class QueueManagedLease {
    private readonly controller = new AbortController();
    private readonly abort = () => this.controller.abort();
    private readonly token: string;
    private expires: number;
    private timer?: ReturnType<typeof setInterval>;
    private watchdog?: ReturnType<typeof setTimeout>;
    private refreshing = false;
    private closed = false;

    constructor(private jobs: DocumentCollection, private id: unknown, lease: ManagedLease,
        private seconds: number, private drain: AbortSignal) {
        this.token = lease.token;
        this.expires = +lease.expires;
        if (drain.aborted) this.abort();
        else drain.addEventListener("abort", this.abort, { once: true });
        this.watch();
        this.timer = setInterval(() => void this.heartbeat(), Math.min(15000, seconds * 1000 / 3));
        this.timer.unref();
    }

    get signal(): AbortSignal {
        return this.controller.signal;
    }

    get lost() {
        return this.closed || Date.now() >= this.expires;
    }

    filter() {
        return { _id: this.id, status: "running", "queue_lease.token": this.token, "queue_lease.expires": { $gt: new Date() } };
    }

    /** A lost reply can also mean the original terminal write committed.
     * Only the still-running owner may flag the job. Never route an acknowledgement error to handler retries. */
    async uncertainOutcome(jobclass: string) {
        const now = new Date();
        const result = await this.jobs.updateOne(this.filter(), {
            $set: { ...review(this.token, "acknowledgement", now), "executions.0.status": "unconfirmed", "executions.0.ended_at": now },
            $unset: { queue_lease: "", queue_slot: "", queue_expires_at: "" },
        });
        if (result.matchedCount) QueueMonitor.count(jobclass, "reviewRequired");
    }

    private watch() {
        if (this.watchdog) clearTimeout(this.watchdog);
        this.watchdog = setTimeout(() => this.close(true), Math.max(0, this.expires - Date.now()));
        this.watchdog.unref();
    }

    private async heartbeat() {
        if (this.refreshing || this.lost) return;
        this.refreshing = true;
        const expires = new Date(Date.now() + this.seconds * 1000);
        try {
            const result = await this.jobs.updateOne(this.filter(), { $set: { "queue_lease.expires": expires } });
            if (this.closed) return;
            if (!result.matchedCount || this.lost) return this.close(true);
            this.expires = +expires;
            this.watch();
        } catch {
            // A temporary outage may recover before expiry. The independent watchdog still fences the attempt.
        } finally {
            this.refreshing = false;
        }
    }

    close(lost = false) {
        this.closed = true;
        if (this.timer) clearInterval(this.timer);
        if (this.watchdog) clearTimeout(this.watchdog);
        this.drain.removeEventListener("abort", this.abort);
        if (lost) this.abort();
    }
}
