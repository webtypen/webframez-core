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
exports.QueueAutomationGate = exports.validateAutomationOptions = void 0;
const ErrorHandler_1 = require("../ErrorHandling/ErrorHandler");
const QueueMonitor_1 = require("./QueueMonitor");
function validateAutomationOptions(automation) {
    const { probeTimeoutMs: timeout, idleBackoff: backoff } = automation;
    if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647)) {
        throw new Error("Invalid queue probeTimeoutMs for " + automation.jobclass);
    }
    if (backoff !== undefined && (!backoff || !Number.isFinite(backoff.multiplier) || backoff.multiplier <= 1
        || !Number.isSafeInteger(backoff.maxSeconds) || backoff.maxSeconds < 1)) {
        throw new Error("Invalid queue idleBackoff for " + automation.jobclass);
    }
}
exports.validateAutomationOptions = validateAutomationOptions;
/** Per worker, independent of job execution and persistent queue state. */
class QueueAutomationGate {
    constructor() {
        this.idle = new Map();
    }
    evaluate(probe, context, timeout) {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            const start = performance.now();
            const drain = context.signal;
            const controller = timeout === undefined ? undefined : new AbortController();
            let timer;
            let stop;
            const interrupted = new Promise((resolve, reject) => {
                stop = () => {
                    resolve(false);
                    controller === null || controller === void 0 ? void 0 : controller.abort();
                };
                drain.addEventListener("abort", stop, { once: true });
                if (timeout !== undefined) {
                    timer = setTimeout(() => {
                        QueueMonitor_1.QueueMonitor.count(context.jobclass, "probeTimeouts");
                        reject(new Error("Queue probe timed out after " + timeout + " ms"));
                        controller === null || controller === void 0 ? void 0 : controller.abort();
                    }, timeout);
                }
            });
            try {
                // A probe that ignores its signal cannot block graceful shutdown or perform a late dispatch.
                return yield Promise.race([interrupted, probe(Object.assign(Object.assign({}, context), { signal: (_a = controller === null || controller === void 0 ? void 0 : controller.signal) !== null && _a !== void 0 ? _a : drain }))]);
            }
            finally {
                QueueMonitor_1.QueueMonitor.probed(context.jobclass, Math.round((performance.now() - start) * 100) / 100);
                if (timer)
                    clearTimeout(timer);
                drain.removeEventListener("abort", stop);
            }
        });
    }
    allows(automation, jobType, signal, worker) {
        var _a, _b, _c;
        return __awaiter(this, void 0, void 0, function* () {
            if (signal.aborted)
                return false;
            const probe = (_b = (_a = automation.shouldDispatch) === null || _a === void 0 ? void 0 : _a.bind(automation)) !== null && _b !== void 0 ? _b : (_c = jobType === null || jobType === void 0 ? void 0 : jobType.shouldDispatch) === null || _c === void 0 ? void 0 : _c.bind(jobType);
            if (!probe)
                return true;
            const { jobclass, idleBackoff, _execution: execution } = automation;
            const { type, value, identifier, scheduled_at: scheduledAt } = execution;
            const interval = type === "every_x_secs" ? value * 1000 : type === "every_x_mins" ? value * 60000 : 0;
            // Calendar schedules must never lose a distinct occurrence. Keys exclude the timestamp and payload.
            const key = idleBackoff && interval > 0
                ? JSON.stringify([automation.automationIndex, jobclass, identifier, type, value]) : undefined;
            const previous = key && this.idle.get(key);
            if (previous && +scheduledAt < previous.until) {
                QueueMonitor_1.QueueMonitor.count(jobclass, "backedOff");
                return false;
            }
            if (key)
                this.idle.delete(key);
            let nextDue = Infinity;
            try {
                const ready = yield this.evaluate(probe, {
                    jobclass, identifier, scheduledAt, payload: execution.payload, signal,
                    setNextDueAt: !key ? undefined : date => {
                        if (!(date instanceof Date) || !Number.isFinite(+date))
                            throw new Error("Invalid queue probe due date");
                        nextDue = Math.min(nextDue, +date);
                    },
                }, automation.probeTimeoutMs);
                if (signal.aborted)
                    return false;
                if (ready)
                    return true;
                QueueMonitor_1.QueueMonitor.count(jobclass, "skipped");
                if (key && idleBackoff) {
                    const delay = Math.min(idleBackoff.maxSeconds * 1000, (previous ? previous.delay : interval) * idleBackoff.multiplier);
                    // Round down to whole schedule intervals so the cap never adds an extra tick.
                    const pause = Math.floor(delay / interval) * interval;
                    this.idle.set(key, { delay, until: Math.min(+scheduledAt + pause, nextDue) });
                }
                return false;
            }
            catch (error) {
                if (signal.aborted)
                    return false;
                QueueMonitor_1.QueueMonitor.count(jobclass, "probeErrors");
                yield ErrorHandler_1.ErrorHandler.report(error, { scope: "command", source: "queue.worker.shouldDispatch", metadata: { worker, jobclass } });
                // Preserve the durable job on probe failure. Its handler rechecks access and eligibility.
                return !signal.aborted;
            }
        });
    }
}
exports.QueueAutomationGate = QueueAutomationGate;
