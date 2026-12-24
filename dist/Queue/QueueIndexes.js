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
exports.verifyQueueIndexes = exports.queueIndexes = exports.queuePolicyIndexes = void 0;
const DBConnection_1 = require("../Database/DBConnection");
const Config_1 = require("../Config");
const QueuePolicy_1 = require("./QueuePolicy");
/** Merge into the host's index catalog. Never build or drop indexes on worker startup. */
const processing = [
    { key: { status: 1, priority: -1, created_at: 1 }, options: { name: "queue_pending_priority", partialFilterExpression: { status: "pending" } } },
    { key: { automation_key: 1, is_automated: 1 }, options: { name: "queue_automation_lookup" } },
    { key: { number: -1 }, options: { name: "queue_number_desc" } },
];
const policies = [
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
exports.queuePolicyIndexes = policies.map(index => (Object.assign({ collection: "queue_jobs" }, index)));
exports.queueIndexes = [
    ...processing.map(index => (Object.assign({ collection: "queue_jobs" }, index))),
    ...exports.queuePolicyIndexes,
];
const verified = new WeakMap();
/** Refuse unsafe coordination on a driver without the required uniqueness guarantees. */
function verifyQueueIndexes() {
    return __awaiter(this, void 0, void 0, function* () {
        if (!(0, QueuePolicy_1.validateQueueOptions)())
            return;
        const { client } = yield DBConnection_1.DBConnection.getConnection();
        if (typeof (client === null || client === void 0 ? void 0 : client.db) !== "function")
            throw new Error("Queue class limits and deduplication require indexed MongoDB coordination.");
        let check = verified.get(client);
        if (!check) {
            check = (() => __awaiter(this, void 0, void 0, function* () {
                const rows = yield client.db().collection("queue_jobs").listIndexes().toArray();
                return new Set(rows.filter(row => row.unique && row.sparse && !row.partialFilterExpression
                    && Object.keys(row.key).length === 1).map(row => Object.keys(row.key)[0]));
            }))().catch(error => { verified.delete(client); throw error; });
            verified.set(client, check);
        }
        const installed = yield check;
        const policies = Object.values(Config_1.Config.get("queue.jobs") || {});
        const required = new Set();
        for (const policy of policies) {
            if (policy === null || policy === void 0 ? void 0 : policy.concurrency)
                required.add("queue_slot");
            if (policy === null || policy === void 0 ? void 0 : policy.deduplication) {
                required.add("queue_waiting");
                if (policy.deduplication.mode !== "unique")
                    required.add("queue_active");
            }
        }
        for (const field of required) {
            if (installed.has(field))
                continue;
            verified.delete(client);
            throw new Error("Install queueIndexes before enabling queue coordination. Missing " + field);
        }
    });
}
exports.verifyQueueIndexes = verifyQueueIndexes;
