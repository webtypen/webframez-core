"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.QueueManagedLease = exports.resolveQueueReview = exports.recoverManagedJobs = exports.managedClaim = void 0;
const crypto_1 = require("crypto");
const os_1 = require("os");
const QueueMonitor_1 = require("./QueueMonitor");
const QueuePolicy_1 = require("./QueuePolicy");
function managedClaim(jobclass, seconds) {
    if (!seconds)
        return {};
    const recovery = (0, QueuePolicy_1.queueOptions)(jobclass).recovery;
    if (!recovery)
        return {};
    return { queue_lease: {
            token: (0, crypto_1.randomUUID)(), host: (0, os_1.hostname)(), pid: process.pid, expires: new Date(Date.now() + seconds * 1000),
            recovery, started: false,
        } };
}
exports.managedClaim = managedClaim;
function confirmedExit(lease) {
    if (lease.host !== (0, os_1.hostname)() || !Number.isSafeInteger(lease.pid) || lease.pid <= 0)
        return false;
    try {
        process.kill(lease.pid, 0);
        return false;
    }
    catch (error) {
        return (error === null || error === void 0 ? void 0 : error.code) === "ESRCH";
    }
}
/** Inspect one bounded batch. Ownership and expiry are checked again in the write.
 * Never revive an unknown owner on another machine after handler admission. */
function recoverManagedJobs(jobs, worker, now = new Date()) {
    var _a;
    return __awaiter(this, void 0, void 0, function* () {
        const filter = { worker, status: "running", embedded_queue: false, "queue_lease.expires": { $lte: now } };
        const rows = yield jobs.find(filter, { maxTimeMS: 3000, projection: {
                _id: 1, jobclass: 1, queue_lease: 1, queue_recoveries: 1, notification_queue_job: 1,
            } }).limit(50).toArray();
        for (const row of rows) {
            const lease = row.queue_lease;
            if (!(lease === null || lease === void 0 ? void 0 : lease.token))
                continue;
            const policy = (0, QueuePolicy_1.queueOptions)(row.jobclass);
            const retry = policy.recovery === "retry" && lease.recovery === "retry"
                && !row.notification_queue_job && (row.queue_recoveries || 0) < ((_a = policy.maxRecoveries) !== null && _a !== void 0 ? _a : 1)
                && (lease.started === false || confirmedExit(lease));
            const values = retry
                ? { status: "pending", started_at: null, ended_at: null, not_before: now, recovered: true }
                : review(lease.token, "lease_expired", now);
            // Keep the active/waiting key through retries and manual review. Other keys can use the slot.
            const result = yield jobs.updateOne(Object.assign(Object.assign({}, filter), { _id: row._id, "queue_lease.token": lease.token, "queue_lease.started": lease.started }), {
                $set: Object.assign(Object.assign({}, values), (lease.started ? { "executions.0.status": "interrupted", "executions.0.ended_at": now } : {})),
                $unset: { queue_lease: "", queue_slot: "", queue_expires_at: "" }, $inc: { queue_recoveries: 1 },
            });
            if (result.matchedCount)
                QueueMonitor_1.QueueMonitor.count(row.jobclass, retry ? "recovered" : "reviewRequired");
        }
    });
}
exports.recoverManagedJobs = recoverManagedJobs;
function review(token, reason, now) {
    return { status: "failed", ended_at: now, queue_review: { token, reason, requested_at: now } };
}
/** Used after an operator has verified external effects. A stale review cannot affect a newer attempt. */
function resolveQueueReview(jobs, id, token, outcome) {
    return __awaiter(this, void 0, void 0, function* () {
        if (!token || typeof token !== "string" || !["finished", "failed", "pending"].includes(outcome))
            throw Error("Invalid queue review.");
        const filter = { _id: id, status: "failed", "queue_review.token": token };
        const job = yield jobs.findOne(filter);
        if (!job)
            return false;
        const update = (0, QueuePolicy_1.queueOutcome)(job, outcome === "pending"
            ? { status: outcome, not_before: null, started_at: null, ended_at: null }
            : { status: outcome, ended_at: new Date() });
        const result = yield jobs.updateOne(filter, Object.assign(Object.assign({}, update), { $unset: Object.assign(Object.assign({}, update.$unset), { queue_review: "" }) }));
        return result.matchedCount === 1;
    });
}
exports.resolveQueueReview = resolveQueueReview;
/** A handler cannot extend a lost lease or acknowledge a successor's delivery. */
class QueueManagedLease {
    constructor(jobs, id, lease, seconds, drain) {
        this.jobs = jobs;
        this.id = id;
        this.seconds = seconds;
        this.drain = drain;
        this.controller = new AbortController();
        this.abort = () => this.controller.abort();
        this.refreshing = false;
        this.closed = false;
        this.token = lease.token;
        this.expires = +lease.expires;
        if (drain.aborted)
            this.abort();
        else
            drain.addEventListener("abort", this.abort, { once: true });
        this.watch();
        this.timer = setInterval(() => void this.heartbeat(), Math.min(15000, seconds * 1000 / 3));
        this.timer.unref();
    }
    get signal() {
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
    uncertainOutcome(jobclass) {
        return __awaiter(this, void 0, void 0, function* () {
            const now = new Date();
            const result = yield this.jobs.updateOne(this.filter(), {
                $set: Object.assign(Object.assign({}, review(this.token, "acknowledgement", now)), { "executions.0.status": "unconfirmed", "executions.0.ended_at": now }),
                $unset: { queue_lease: "", queue_slot: "", queue_expires_at: "" },
            });
            if (result.matchedCount)
                QueueMonitor_1.QueueMonitor.count(jobclass, "reviewRequired");
        });
    }
    watch() {
        if (this.watchdog)
            clearTimeout(this.watchdog);
        this.watchdog = setTimeout(() => this.close(true), Math.max(0, this.expires - Date.now()));
        this.watchdog.unref();
    }
    heartbeat() {
        return __awaiter(this, void 0, void 0, function* () {
            if (this.refreshing || this.lost)
                return;
            this.refreshing = true;
            const expires = new Date(Date.now() + this.seconds * 1000);
            try {
                const result = yield this.jobs.updateOne(this.filter(), { $set: { "queue_lease.expires": expires } });
                if (this.closed)
                    return;
                if (!result.matchedCount || this.lost)
                    return this.close(true);
                this.expires = +expires;
                this.watch();
            }
            catch (_a) {
                // A temporary outage may recover before expiry. The independent watchdog still fences the attempt.
            }
            finally {
                this.refreshing = false;
            }
        });
    }
    close(lost = false) {
        this.closed = true;
        if (this.timer)
            clearInterval(this.timer);
        if (this.watchdog)
            clearTimeout(this.watchdog);
        this.drain.removeEventListener("abort", this.abort);
        if (lost)
            this.abort();
    }
}
exports.QueueManagedLease = QueueManagedLease;
