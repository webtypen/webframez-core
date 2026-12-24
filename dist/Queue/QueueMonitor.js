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
var __rest = (this && this.__rest) || function (s, e) {
    var t = {};
    for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p) && e.indexOf(p) < 0)
        t[p] = s[p];
    if (s != null && typeof Object.getOwnPropertySymbols === "function")
        for (var i = 0, p = Object.getOwnPropertySymbols(s); i < p.length; i++) {
            if (e.indexOf(p[i]) < 0 && Object.prototype.propertyIsEnumerable.call(s, p[i]))
                t[p[i]] = s[p[i]];
        }
    return t;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.QueueMonitor = void 0;
const QueuePressure_1 = require("../Hooks/QueuePressure");
const QueuePolicy_1 = require("./QueuePolicy");
const Config_1 = require("../Config");
const DBConnection_1 = require("../Database/DBConnection");
function initial() {
    return { skipped: 0, backedOff: 0, coalesced: 0, probeErrors: 0, limited: 0, empty: 0, failed: 0, retried: 0,
        recovered: 0, reviewRequired: 0, probeTimeouts: 0, probes: 0, probeTotalMs: 0, probeMaxMs: 0,
        durations: [], delays: [], scheduled: 0,
        attempts: 0, totalMs: 0, maxMs: 0, waits: [] };
}
function sample(values, value) {
    if (values.length === 256)
        values.shift();
    values.push(value);
}
function percentile95(values) {
    return values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] : null;
}
/** Per process, bounded, no job identifiers or payloads. Queue depth is queried only on demand. */
class QueueMonitor {
    static row(name) {
        if (!this.rows.has(name) && this.rows.size >= 128)
            name = "other";
        if (!this.rows.has(name))
            this.rows.set(name, initial());
        return this.rows.get(name);
    }
    static count(name, key) {
        if (key !== "failed" && key !== "retried")
            (0, QueuePressure_1.pressure)(key);
        if (Config_1.Config.get("queue.monitoring") === true)
            this.row(name)[key]++;
    }
    static probed(name, durationMs) {
        (0, QueuePressure_1.pressure)("probe", durationMs);
        if (Config_1.Config.get("queue.monitoring") !== true)
            return;
        const row = this.row(name);
        row.probes++;
        row.probeTotalMs += durationMs;
        row.probeMaxMs = Math.max(row.probeMaxMs, durationMs);
        sample(row.durations, durationMs);
    }
    /** Report actual domain admission once per due occurrence, independently of queue wait. */
    static schedulerDelay(name, delayMs) {
        if (Config_1.Config.get("queue.monitoring") !== true || !Number.isFinite(delayMs))
            return;
        const row = this.row(name);
        row.scheduled++;
        sample(row.delays, Math.max(0, delayMs));
    }
    static settled(job, start, status, retry = false, empty = false) {
        if (empty)
            (0, QueuePressure_1.pressure)("empty");
        if (Config_1.Config.get("queue.monitoring") !== true)
            return;
        const row = this.row(job.jobclass);
        const ms = Math.max(0, Date.now() - +start);
        row.totalMs += ms;
        row.maxMs = Math.max(row.maxMs, ms);
        if (retry)
            row.retried++;
        if (status === "failed" || retry)
            row.failed++;
        if (empty)
            row.empty++;
        const ready = Math.max(+new Date(job.created_at), +new Date(job.not_before || 0));
        if (Number.isFinite(ready) && ready <= +start) {
            sample(row.waits, +start - ready);
        }
        row.attempts++;
    }
    static snapshot() {
        return Object.fromEntries([...this.rows].map((_a) => {
            var [name, _b] = _a, { waits, totalMs, durations, delays, probeTotalMs } = _b, row = __rest(_b, ["waits", "totalMs", "durations", "delays", "probeTotalMs"]);
            return [name, Object.assign(Object.assign({}, row), { errorRate: row.attempts ? row.failed / row.attempts : null, averageMs: row.attempts ? Math.round(totalMs / row.attempts) : null, waitP95Ms: percentile95(waits), probeAverageMs: row.probes ? Math.round(probeTotalMs / row.probes * 100) / 100 : null, probeP95Ms: percentile95(durations), schedulerDelayP95Ms: percentile95(delays) })];
        }));
    }
    static depth(now = new Date()) {
        return __awaiter(this, void 0, void 0, function* () {
            const jobs = (yield DBConnection_1.DBConnection.getDocumentStore()).collection("queue_jobs");
            const running = { $eq: ["$status", "running"] };
            const pending = { $eq: ["$status", "pending"] };
            const due = { $ifNull: ["$not_before", "$created_at"] };
            const ready = { $and: [pending, { $lte: [due, now] }] };
            const expires = { $cond: ["$embedded_queue", "$lease_until", "$queue_lease.expires"] };
            const active = { status: { $in: ["pending", "running"] } };
            const match = (0, QueuePolicy_1.requiresManagedRecovery)()
                ? { $or: [active, { "queue_review.requested_at": { $exists: true } }] } : active;
            const rows = yield jobs.aggregate([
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
            const age = (date) => date ? Math.max(0, +now - +date) : null;
            return rows.map((_a) => {
                var _b;
                var { oldestReadyAt, oldestRunningAt } = _a, row = __rest(_a, ["oldestReadyAt", "oldestRunningAt"]);
                const classLimit = (_b = (0, QueuePolicy_1.queueOptions)(row._id).concurrency) !== null && _b !== void 0 ? _b : null;
                return Object.assign(Object.assign({}, row), { oldestReadyMs: age(oldestReadyAt), oldestRunningMs: age(oldestRunningAt), classLimit, blockedByLimit: row.pending > row.delayed && classLimit !== null && row.occupiedSlots >= classLimit });
            });
        });
    }
}
exports.QueueMonitor = QueueMonitor;
QueueMonitor.rows = new Map();
