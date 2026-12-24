"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.queueOutcome = exports.validateQueueOptions = exports.requiresManagedRecovery = exports.requiresQueueCoordination = exports.queueOptions = exports.technicalQueueRetention = void 0;
const Config_1 = require("../Config");
exports.technicalQueueRetention = {
    finishedDays: 14, failedDays: 30, canceledDays: 7, emptyJobsDays: 1,
};
function queueOptions(jobclass) {
    var _a;
    return ((_a = Config_1.Config.get("queue.jobs")) === null || _a === void 0 ? void 0 : _a[jobclass]) || {};
}
exports.queueOptions = queueOptions;
function retention(options) {
    if (!options.retention)
        return;
    return Object.assign(Object.assign(Object.assign({}, exports.technicalQueueRetention), Config_1.Config.get("queue.retention")), (options.retention === true ? {} : options.retention));
}
function requiresQueueCoordination(jobclasses) {
    const policies = Config_1.Config.get("queue.jobs") || {};
    return Object.entries(policies).some(([name, options]) => ((options === null || options === void 0 ? void 0 : options.concurrency) || (options === null || options === void 0 ? void 0 : options.deduplication)) && (!jobclasses || jobclasses.includes(name)));
}
exports.requiresQueueCoordination = requiresQueueCoordination;
function requiresManagedRecovery(jobclasses) {
    const policies = Config_1.Config.get("queue.jobs") || {};
    return Object.entries(policies).some(([name, options]) => (options === null || options === void 0 ? void 0 : options.recovery) && (!jobclasses || jobclasses.includes(name)));
}
exports.requiresManagedRecovery = requiresManagedRecovery;
function validateQueueOptions() {
    const policies = Config_1.Config.get("queue.jobs") || {};
    for (const [name, options] of Object.entries(policies)) {
        if (!options)
            continue;
        const { concurrency, deduplication: rule } = options;
        if (options.recovery !== undefined && !["manual", "retry"].includes(options.recovery)
            || options.maxRecoveries !== undefined && (!Number.isSafeInteger(options.maxRecoveries)
                || options.maxRecoveries < 1 || options.maxRecoveries > 100)) {
            throw new Error("Invalid queue recovery policy for " + name);
        }
        if (options.retention !== undefined && typeof options.retention !== "boolean"
            && (!options.retention || typeof options.retention !== "object" || Array.isArray(options.retention))) {
            throw new Error("Invalid queue retention for " + name);
        }
        if (concurrency !== undefined && (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32)) {
            throw new Error("Invalid queue class concurrency for " + name);
        }
        if (rule && (!["unique", "latest", "debounce"].includes(rule.mode)
            || !(typeof rule.key === "function" || typeof rule.key === "string" && rule.key.trim())
            || rule.mode === "debounce" && (![rule.delaySeconds, rule.maxWaitSeconds].every(Number.isSafeInteger)
                || rule.delaySeconds < 1 || rule.maxWaitSeconds < rule.delaySeconds || rule.maxWaitSeconds > 31536000))) {
            throw new Error("Invalid queue deduplication for " + name);
        }
        const days = retention(options);
        if (days && Object.values(days).some(value => typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 36500)) {
            throw new Error("Invalid queue retention for " + name);
        }
    }
    return requiresQueueCoordination();
}
exports.validateQueueOptions = validateQueueOptions;
/** Terminal updates release both reservations in the same write as the outcome.
 * A rescheduled job keeps its key but releases its class slot. */
function queueOutcome(job, values, empty = false) {
    const unset = {};
    if (job.queue_lease)
        unset.queue_lease = "";
    if (job.queue_slot)
        unset.queue_slot = "";
    if (["finished", "failed", "canceled"].includes(values.status)) {
        if (job.queue_active)
            unset.queue_active = "";
        if (job.queue_waiting)
            unset.queue_waiting = "";
        const policy = retention(queueOptions(job.jobclass));
        if (policy) {
            const days = values.status === "failed" ? policy.failedDays : values.status === "canceled" ? policy.canceledDays
                : empty ? policy.emptyJobsDays : policy.finishedDays;
            if (values.ended_at instanceof Date && Number.isSafeInteger(days) && days > 0 && days <= 36500) {
                values.queue_expires_at = new Date(+values.ended_at + days * 86400000);
            }
        }
    }
    return Object.assign({ $set: values }, (Object.keys(unset).length ? { $unset: unset } : {}));
}
exports.queueOutcome = queueOutcome;
