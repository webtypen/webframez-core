import { DBConnection } from "../Database/DBConnection";
import { Config } from "../Config";
import { validateQueueOptions, QueueJobOptions } from "./QueuePolicy";

export interface QueueIndex {
    collection: string;
    key: Record<string, number>;
    options: {
        name: string;
        partialFilterExpression?: Record<string, any>;
        unique?: boolean;
        sparse?: boolean;
        expireAfterSeconds?: number;
    };
}

/** Merge into the host's index catalog. Never build or drop indexes on worker startup. */
const processing: Omit<QueueIndex, "collection">[] = [
    { key: { status: 1, priority: -1, created_at: 1 }, options: { name: "queue_pending_priority", partialFilterExpression: { status: "pending" } } },
    { key: { automation_key: 1, is_automated: 1 }, options: { name: "queue_automation_lookup" } },
    { key: { number: -1 }, options: { name: "queue_number_desc" } },
];

const policies: Omit<QueueIndex, "collection">[] = [
    { key: { status: 1, jobclass: 1, not_before: 1 }, options: { name: "queue_depth",
        partialFilterExpression: { status: { $in: ["pending", "running"] } } } },
    { key: { "queue_review.requested_at": 1 }, options: { name: "queue_review", sparse: true } },
    { key: { queue_expires_at: 1 }, options: { name: "queue_expiry", expireAfterSeconds: 0,
        partialFilterExpression: { status: { $in: ["finished", "failed", "canceled"] } } } },
    ...["queue_waiting", "queue_active", "queue_slot"].map(field => ({
        key: { [field]: 1 }, options: { name: field, unique: true, sparse: true },
    })),
];

/** Additions for hosts that already index pending jobs, automation keys and job numbers. */
export const queuePolicyIndexes: QueueIndex[] = policies.map(index => ({ collection: "queue_jobs", ...index }));
export const queueIndexes: QueueIndex[] = [
    ...processing.map(index => ({ collection: "queue_jobs", ...index })),
    ...queuePolicyIndexes,
];

const verified = new WeakMap<object, Promise<Set<string>>>();

/** Refuse unsafe coordination on a driver without the required uniqueness guarantees. */
export async function verifyQueueIndexes() {
    if (!validateQueueOptions()) return;
    const { client } = await DBConnection.getConnection();
    if (typeof client?.db !== "function") throw new Error("Queue class limits and deduplication require indexed MongoDB coordination.");
    let check = verified.get(client);
    if (!check) {
        check = (async () => {
            const rows: any[] = await client.db().collection("queue_jobs").listIndexes().toArray();
            return new Set(rows.filter(row => row.unique && row.sparse && !row.partialFilterExpression
                && Object.keys(row.key).length === 1).map(row => Object.keys(row.key)[0]));
        })().catch(error => { verified.delete(client); throw error; });
        verified.set(client, check);
    }
    const installed = await check;
    const policies: QueueJobOptions[] = Object.values(Config.get("queue.jobs") || {});
    const required = new Set<string>();
    for (const policy of policies) {
        if (policy?.concurrency) required.add("queue_slot");
        if (policy?.deduplication) {
            required.add("queue_waiting");
            if (policy.deduplication.mode !== "unique") required.add("queue_active");
        }
    }
    for (const field of required) {
        if (installed.has(field)) continue;
        verified.delete(client);
        throw new Error("Install queueIndexes before enabling queue coordination. Missing " + field);
    }
}
