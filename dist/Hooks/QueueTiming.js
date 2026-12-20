"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.bindQueueAttempt = exports.eligibility = exports.observeQueueAttempts = void 0;
let observer;
function observeQueueAttempts(next) {
    observer = next;
}
exports.observeQueueAttempts = observeQueueAttempts;
function time(value) {
    return value instanceof Date ? value.getTime() : typeof value === "string" && /Z$/.test(value) ? Date.parse(value) : NaN;
}
// Called after the atomic claim, with the current execution already prepended.
// Refuse to infer eligibility for reclaimed work or a missing retry deadline.
function eligibility(job) {
    var _a;
    const prior = (_a = job.executions) === null || _a === void 0 ? void 0 : _a[1];
    const previous = (prior === null || prior === void 0 ? void 0 : prior.status) || (job.attempts_made > 1 ? "unknown" : "initial");
    const claimed = time(job.started_at);
    const created = time(job.created_at);
    const due = job.not_before == null ? created : time(job.not_before);
    if (previous !== "initial" && (!["failed", "finished", "handed_off"].includes(previous) || job.not_before == null))
        return { previous };
    const ready = Math.max(created, due, prior ? time(prior.ended_at) : created);
    const wait = claimed - ready;
    return { previous, wait: Number.isSafeInteger(wait) && wait >= 0 ? wait : undefined };
}
exports.eligibility = eligibility;
function bindQueueAttempt(operation, job) {
    if (!observer)
        return;
    try {
        return observer(operation, eligibility(job));
    }
    catch (_a) {
        return observer(operation, { previous: "unknown" });
    }
}
exports.bindQueueAttempt = bindQueueAttempt;
