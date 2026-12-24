import crypto from "crypto";
import type { DocumentCollection } from "../Database/DatabaseAdapter";
import { verifyQueueIndexes } from "./QueueIndexes";
import { QueueMonitor } from "./QueueMonitor";
import { managedClaim } from "./QueueManagedLease";
import { queueOptions, QueueDeduplication, requiresManagedRecovery, requiresQueueCoordination } from "./QueuePolicy";

function group(job: any, rule: QueueDeduplication) {
    const key = typeof rule.key === "function" ? rule.key(job) : rule.key;
    if (typeof key !== "string" || !key.trim()) throw new Error("Missing queue deduplication key for " + job.jobclass);
    // Keep distinct routing, credentials and attribution separate even with a static key.
    return crypto.createHash("sha256").update(JSON.stringify([
        job.jobclass, job.worker ?? null, job.execution_context ?? {}, rule.mode, key,
    ])).digest("hex");
}

function buffer(job: any, rule: QueueDeduplication, key: string, previous?: any) {
    const row = { ...job, queue_waiting: key, queue_mode: rule.mode, queue_revision: (previous?.queue_revision || 0) + 1,
        queue_received_at: job.created_at };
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
export async function dispatchGrouped(jobs: DocumentCollection, job: any, rule: QueueDeduplication) {
    await verifyQueueIndexes();
    const key = group(job, rule);
    for (let attempt = 0; attempt < 64; attempt++) {
        const previous = await jobs.findOne({ queue_waiting: key });
        if (previous) {
            const older = job.automation_key ? previous.automation_execution?.scheduled_at >= job.automation_execution.scheduled_at
                : previous.queue_received_at > job.created_at;
            if (rule.mode === "unique" || older) {
                QueueMonitor.count(job.jobclass, "coalesced");
                return previous;
            }
            const next = buffer(job, rule, key, previous);
            const result = await jobs.replaceOne({
                _id: previous._id, queue_waiting: key, queue_revision: previous.queue_revision, status: "pending",
            }, next);
            if (!result.matchedCount) continue;
            QueueMonitor.count(job.jobclass, "coalesced");
            return next;
        }
        const next = buffer(job, rule, key);
        try {
            await jobs.insertOne(next);
            return next;
        } catch (error: any) {
            if (error.code !== 11000) throw error;
            if (job.automation_key) {
                const existing = await jobs.findOne({ _id: job._id });
                if (existing) return existing;
            }
            if (!error.keyPattern?.queue_waiting) throw error;
        }
    }
    throw new Error("Concurrent queue dispatch did not settle for " + job.jobclass);
}

const sort = { priority: -1, created_at: 1 };

/** No extra query on the legacy path. For opt-in coordination, selecting a
 * candidate is advisory. Only the conditional update acquires the key and slot. */
export async function claimJob(jobs: DocumentCollection, filter: any, fields: any, coordinated: boolean, leaseSeconds?: number) {
    // A worker's class list may be a dynamic getter. Check the actual claim filter.
    const classes = filter.jobclass?.$in;
    const leased = leaseSeconds && requiresManagedRecovery(classes);
    if (!leased && (!coordinated || (Array.isArray(classes) && !requiresQueueCoordination(classes)))) {
        return jobs.findOneAndUpdate(filter, { $set: fields }, { sort, returnDocument: "after" });
    }
    const blocked: any[] = [];
    for (let attempt = 0; attempt < 64; attempt++) {
        const query = blocked.length ? { ...filter, $nor: blocked } : filter;
        const candidate = await jobs.findOne(query, {
            sort, projection: { _id: 1, jobclass: 1, queue_mode: 1, queue_waiting: 1, queue_revision: 1 },
        });
        if (!candidate) return null;
        const limit = queueOptions(candidate.jobclass).concurrency;
        const key = candidate.queue_mode !== "unique" && candidate.queue_waiting;
        const check = { ...query, _id: candidate._id, jobclass: candidate.jobclass, ...(candidate.queue_revision ? { queue_revision: candidate.queue_revision } : {}) };
        for (let slot = 0; slot < (limit || 1); slot++) {
            const update = {
                $set: { ...fields, ...managedClaim(candidate.jobclass, leaseSeconds), ...(limit ? { queue_slot: candidate.jobclass + ":" + slot } : {}), ...(key ? { queue_active: key } : {}) },
                ...(key ? { $unset: { queue_waiting: "" } } : {}),
            };
            try {
                const claimed = await jobs.findOneAndUpdate(check, update, { returnDocument: "after" });
                if (claimed) return claimed;
                break;
            } catch (error: any) {
                if (error.code !== 11000) throw error;
                if (key && error.keyPattern?.queue_active) {
                    blocked.push({ queue_waiting: key });
                } else if (limit && error.keyPattern?.queue_slot) {
                    if (slot + 1 < limit) continue;
                    blocked.push({ jobclass: candidate.jobclass });
                } else throw error;
                QueueMonitor.count(candidate.jobclass, "limited");
                break;
            }
        }
    }
    return null;
}
