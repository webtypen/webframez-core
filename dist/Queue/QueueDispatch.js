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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.claimJob = exports.dispatchGrouped = void 0;
const crypto_1 = __importDefault(require("crypto"));
const QueueIndexes_1 = require("./QueueIndexes");
const QueueMonitor_1 = require("./QueueMonitor");
const QueueManagedLease_1 = require("./QueueManagedLease");
const QueuePolicy_1 = require("./QueuePolicy");
function group(job, rule) {
    var _a, _b;
    const key = typeof rule.key === "function" ? rule.key(job) : rule.key;
    if (typeof key !== "string" || !key.trim())
        throw new Error("Missing queue deduplication key for " + job.jobclass);
    // Keep distinct routing, credentials and attribution separate even with a static key.
    return crypto_1.default.createHash("sha256").update(JSON.stringify([
        job.jobclass,
        (_a = job.worker) !== null && _a !== void 0 ? _a : null,
        (_b = job.execution_context) !== null && _b !== void 0 ? _b : {},
        rule.mode, key,
    ])).digest("hex");
}
function buffer(job, rule, key, previous) {
    const row = Object.assign(Object.assign({}, job), { queue_waiting: key, queue_mode: rule.mode, queue_revision: ((previous === null || previous === void 0 ? void 0 : previous.queue_revision) || 0) + 1, queue_received_at: job.created_at });
    if (previous) {
        row._id = previous._id;
        row.number = previous.number;
        row.created_at = previous.created_at;
    }
    if (rule.mode === "debounce") {
        const deadline = +row.created_at + rule.maxWaitSeconds * 1000;
        row.not_before = new Date(Math.max(+job.not_before || 0, Math.min(deadline, +job.created_at + rule.delaySeconds * 1000)));
    }
    return row;
}
/** The sparse unique waiting key arbitrates competing producers. The revision
 * check prevents a replacement from modifying a job already taken by a worker. */
function dispatchGrouped(jobs, job, rule) {
    var _a, _b;
    return __awaiter(this, void 0, void 0, function* () {
        yield (0, QueueIndexes_1.verifyQueueIndexes)();
        const key = group(job, rule);
        for (let attempt = 0; attempt < 64; attempt++) {
            const previous = yield jobs.findOne({ queue_waiting: key });
            if (previous) {
                const older = job.automation_key ? ((_a = previous.automation_execution) === null || _a === void 0 ? void 0 : _a.scheduled_at) >= job.automation_execution.scheduled_at
                    : previous.queue_received_at > job.created_at;
                if (rule.mode === "unique" || older) {
                    QueueMonitor_1.QueueMonitor.count(job.jobclass, "coalesced");
                    return previous;
                }
                const next = buffer(job, rule, key, previous);
                const result = yield jobs.replaceOne({
                    _id: previous._id, queue_waiting: key, queue_revision: previous.queue_revision, status: "pending",
                }, next);
                if (!result.matchedCount)
                    continue;
                QueueMonitor_1.QueueMonitor.count(job.jobclass, "coalesced");
                return next;
            }
            const next = buffer(job, rule, key);
            try {
                yield jobs.insertOne(next);
                return next;
            }
            catch (error) {
                if (error.code !== 11000)
                    throw error;
                if (job.automation_key) {
                    const existing = yield jobs.findOne({ _id: job._id });
                    if (existing)
                        return existing;
                }
                if (!((_b = error.keyPattern) === null || _b === void 0 ? void 0 : _b.queue_waiting))
                    throw error;
            }
        }
        throw new Error("Concurrent queue dispatch did not settle for " + job.jobclass);
    });
}
exports.dispatchGrouped = dispatchGrouped;
const sort = { priority: -1, created_at: 1 };
/** No extra query on the legacy path. For opt-in coordination, selecting a
 * candidate is advisory. Only the conditional update acquires the key and slot. */
function claimJob(jobs, filter, fields, coordinated, leaseSeconds) {
    var _a, _b, _c;
    return __awaiter(this, void 0, void 0, function* () {
        // A worker's class list may be a dynamic getter. Check the actual claim filter.
        const classes = (_a = filter.jobclass) === null || _a === void 0 ? void 0 : _a.$in;
        const leased = leaseSeconds && (0, QueuePolicy_1.requiresManagedRecovery)(classes);
        if (!leased && (!coordinated || (Array.isArray(classes) && !(0, QueuePolicy_1.requiresQueueCoordination)(classes)))) {
            return jobs.findOneAndUpdate(filter, { $set: fields }, { sort, returnDocument: "after" });
        }
        const blocked = [];
        for (let attempt = 0; attempt < 64; attempt++) {
            const query = blocked.length ? Object.assign(Object.assign({}, filter), { $nor: blocked }) : filter;
            const candidate = yield jobs.findOne(query, {
                sort, projection: { _id: 1, jobclass: 1, queue_mode: 1, queue_waiting: 1, queue_revision: 1 },
            });
            if (!candidate)
                return null;
            const limit = (0, QueuePolicy_1.queueOptions)(candidate.jobclass).concurrency;
            const key = candidate.queue_mode !== "unique" && candidate.queue_waiting;
            const check = Object.assign(Object.assign(Object.assign({}, query), { _id: candidate._id, jobclass: candidate.jobclass }), (candidate.queue_revision ? { queue_revision: candidate.queue_revision } : {}));
            for (let slot = 0; slot < (limit || 1); slot++) {
                const update = Object.assign({ $set: Object.assign(Object.assign(Object.assign(Object.assign({}, fields), (0, QueueManagedLease_1.managedClaim)(candidate.jobclass, leaseSeconds)), (limit ? { queue_slot: candidate.jobclass + ":" + slot } : {})), (key ? { queue_active: key } : {})) }, (key ? { $unset: { queue_waiting: "" } } : {}));
                try {
                    const claimed = yield jobs.findOneAndUpdate(check, update, { returnDocument: "after" });
                    if (claimed)
                        return claimed;
                    break;
                }
                catch (error) {
                    if (error.code !== 11000)
                        throw error;
                    if (key && ((_b = error.keyPattern) === null || _b === void 0 ? void 0 : _b.queue_active)) {
                        blocked.push({ queue_waiting: key });
                    }
                    else if (limit && ((_c = error.keyPattern) === null || _c === void 0 ? void 0 : _c.queue_slot)) {
                        if (slot + 1 < limit)
                            continue;
                        blocked.push({ jobclass: candidate.jobclass });
                    }
                    else
                        throw error;
                    QueueMonitor_1.QueueMonitor.count(candidate.jobclass, "limited");
                    break;
                }
            }
        }
        return null;
    });
}
exports.claimJob = claimJob;
