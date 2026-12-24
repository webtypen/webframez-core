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
exports.Queue = void 0;
const QueueDispatch_1 = require("./QueueDispatch");
const QueueMonitor_1 = require("./QueueMonitor");
const QueuePolicy_1 = require("./QueuePolicy");
const QueueIndexes_1 = require("./QueueIndexes");
const NotificationService_1 = require("../Notifications/NotificationService");
const QueueJobNotification_1 = require("./QueueJobNotification");
const QueueHandoff_1 = require("./QueueHandoff");
const QueueWorkerCapacity_1 = require("./QueueWorkerCapacity");
const QueueExecutionContext_1 = require("./QueueExecutionContext");
const ErrorHandler_1 = require("../ErrorHandling/ErrorHandler");
const crypto_1 = __importDefault(require("crypto"));
const DBConnection_1 = require("../Database/DBConnection");
const QueueJobsRegisty_1 = require("./QueueJobsRegisty");
const QueueRetryLimitError_1 = require("./QueueRetryLimitError");
const QueueRetryPolicy_1 = require("./QueueRetryPolicy");
/** Embedded worker for applications whose database must stay in one process (e.g. DuckDB).
 * Uses the same queue_jobs records and BaseQueueJob handlers as console workers. */
class Queue {
    static collection() {
        return __awaiter(this, void 0, void 0, function* () { return (yield DBConnection_1.DBConnection.getDocumentStore()).collection("queue_jobs"); });
    }
    static enqueue(jobclass, props = {}) {
        return __awaiter(this, void 0, void 0, function* () {
            QueueJobsRegisty_1.QueueJobsRegisty.getJobOrFail(jobclass);
            const jobs = yield this.collection();
            const id = props._id || crypto_1.default.randomUUID();
            const row = Object.assign(Object.assign({}, props), { execution_context: QueueExecutionContext_1.QueueExecutionContext.capture(), _id: id, jobclass, status: "pending", created_at: new Date(), not_before: null, worker: null });
            const rule = (0, QueuePolicy_1.queueOptions)(jobclass).deduplication;
            // An explicit ID already defines the caller's idempotency contract.
            if (rule && !props._id)
                return (0, QueueDispatch_1.dispatchGrouped)(jobs, row, rule);
            yield jobs.updateOne({ _id: id }, { $setOnInsert: row }, { upsert: true });
            return jobs.findOne({ _id: id });
        });
    }
    static start(jobclasses, intervalMs = 1000) {
        if (this.timer)
            return;
        const controller = new AbortController();
        this.controller = controller;
        const tick = () => {
            if (controller.signal.aborted || this.running)
                return;
            this.running = this.runOnce(jobclasses, controller.signal)
                .catch(error => ErrorHandler_1.ErrorHandler.report(error, { scope: "job", source: "queue.embedded.poll", job: { worker: this.worker } }))
                .finally(() => {
                this.running = undefined;
            });
        };
        this.timer = setInterval(tick, intervalMs);
        this.timer.unref();
        if (this.running)
            void this.running.then(tick, tick);
        else
            tick();
    }
    static stop() {
        return __awaiter(this, void 0, void 0, function* () {
            if (this.timer)
                clearInterval(this.timer);
            this.timer = undefined;
            const controller = this.controller;
            this.controller = undefined;
            controller === null || controller === void 0 ? void 0 : controller.abort();
            yield this.running;
        });
    }
    /** Independent bounded worker pool. Draining stops claims and lets active jobs finish. */
    static createWorker(jobclasses, options = {}) {
        var _a;
        const plan = QueueWorkerCapacity_1.QueueWorkerCapacity.slots(options, jobclasses);
        const intervalMs = (_a = options.intervalMs) !== null && _a !== void 0 ? _a : 1000;
        if (!Number.isFinite(intervalMs) || intervalMs < 10) {
            throw new Error("Invalid queue worker concurrency or polling interval.");
        }
        const controller = new AbortController();
        const drain = new AbortController();
        const active = new Map();
        let stopped = false;
        const tick = (only) => {
            if (stopped || active.size >= plan.length)
                return;
            // Only slots admitted on this tick share lease recovery. Claims stay independent.
            const poll = {};
            for (let index = 0; index < plan.length; index++) {
                if (active.has(index) || only !== undefined && only !== index)
                    continue;
                if (!QueueWorkerCapacity_1.QueueWorkerCapacity.available(options))
                    break;
                const reserved = plan[index];
                this.polls.set(controller.signal, { poll, refill: () => setImmediate(() => tick(index)) });
                const work = QueueExecutionContext_1.QueueExecutionContext.withDrainSignal(drain.signal, () => this.runOnce(reserved ? [reserved] : jobclasses, controller.signal))
                    .catch(error => ErrorHandler_1.ErrorHandler.report(error, { scope: "job", source: "queue.embedded.poll" }))
                    .then(() => undefined)
                    .finally(() => { active.delete(index); });
                active.set(index, work);
            }
            this.polls.delete(controller.signal);
        };
        const timer = setInterval(tick, intervalMs);
        timer.unref();
        tick();
        return {
            stop: ({ drain: graceful = false } = {}) => __awaiter(this, void 0, void 0, function* () {
                stopped = true;
                clearInterval(timer);
                drain.abort();
                if (!graceful)
                    controller.abort();
                yield Promise.all([...active.values()]);
            }),
        };
    }
    static recoverExpiredJobs(coordinated) {
        return __awaiter(this, void 0, void 0, function* () {
            if (coordinated)
                yield (0, QueueIndexes_1.verifyQueueIndexes)();
            const jobs = yield this.collection();
            yield jobs.updateMany({ status: "running", embedded_queue: true, lease_until: { $lt: new Date() } }, { $set: { status: "pending", worker: null, recovered: true }, $unset: { queue_slot: "" } });
            return jobs;
        });
    }
    static runOnce(jobclasses, signal) {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            const stopping = () => { var _a; return (signal === null || signal === void 0 ? void 0 : signal.aborted) || ((_a = QueueExecutionContext_1.QueueExecutionContext.drainSignal) === null || _a === void 0 ? void 0 : _a.aborted); };
            if (stopping())
                return;
            const coordinated = (0, QueuePolicy_1.validateQueueOptions)();
            const slot = signal && this.polls.get(signal);
            const poll = slot === null || slot === void 0 ? void 0 : slot.poll;
            const recovery = (_a = poll === null || poll === void 0 ? void 0 : poll.jobs) !== null && _a !== void 0 ? _a : this.recoverExpiredJobs(coordinated);
            const joining = Boolean(poll === null || poll === void 0 ? void 0 : poll.jobs);
            if (poll)
                poll.jobs = recovery;
            // Only the first slot reports a shared recovery failure.
            const jobs = yield (joining ? recovery.catch(() => null) : recovery);
            if (!jobs || stopping())
                return;
            const now = new Date();
            const token = crypto_1.default.randomUUID();
            const job = yield (0, QueueDispatch_1.claimJob)(jobs, {
                status: "pending", jobclass: { $in: jobclasses },
                $or: [{ not_before: null }, { not_before: { $lte: now } }],
            }, {
                status: "running", worker: this.worker, embedded_queue: true, lease_token: token,
                lease_until: new Date(Date.now() + 60000), started_at: now,
            }, coordinated);
            if (!job)
                return;
            const filter = { _id: job._id, lease_token: token, status: "running" };
            const release = (restore = {}) => __awaiter(this, void 0, void 0, function* () {
                yield jobs.updateOne(filter, (0, QueuePolicy_1.queueOutcome)(job, Object.assign({ status: "pending", worker: null, started_at: null, lease_token: null, lease_until: null }, restore)));
            });
            if (stopping())
                return release();
            yield ErrorHandler_1.ErrorHandler.withContext({ scope: "job", operationId: token, source: "queue.embedded", job: { id: String(job._id), number: job.number, jobclass: job.jobclass, worker: this.worker, attempt: QueueRetryPolicy_1.QueueRetryPolicy.attempts(job) + 1 } }, () => __awaiter(this, void 0, void 0, function* () {
                var _b, _c, _d, _e;
                const controller = new AbortController();
                const abort = () => controller.abort();
                signal === null || signal === void 0 ? void 0 : signal.addEventListener("abort", abort, { once: true });
                if (signal === null || signal === void 0 ? void 0 : signal.aborted)
                    controller.abort();
                const heartbeat = setInterval(() => { void jobs.updateOne(filter, { $set: { lease_until: new Date(Date.now() + 60000) } }).then((result) => { if (!result.matchedCount)
                    controller.abort(); }).catch(() => controller.abort()); }, 15000);
                heartbeat.unref();
                const owner = { worker: this.worker, instance: this.worker, pid: process.pid, generation: this.worker };
                const previousAttempts = QueueRetryPolicy_1.QueueRetryPolicy.attempts(job);
                const previousFailures = QueueRetryPolicy_1.QueueRetryPolicy.failures(job);
                // A shutdown during reservation must not consume an attempt or complete a handoff.
                const previous = {
                    attempts_made: previousAttempts,
                    first_started_at: (_b = job.first_started_at) !== null && _b !== void 0 ? _b : null,
                    handoffs: (_c = job.handoffs) !== null && _c !== void 0 ? _c : [],
                };
                job.handoffs = QueueHandoff_1.QueueHandoff.resume(job.handoffs, owner, now);
                job.first_started_at = QueueRetryPolicy_1.QueueRetryPolicy.startedAt(job, now);
                job.attempts_made = previousAttempts + 1;
                let policy = null;
                let handler = null;
                try {
                    // Persist the attempt before calling user code, including across lease recovery.
                    const reserved = yield jobs.updateOne(filter, { $set: {
                            first_started_at: job.first_started_at,
                            attempts_made: job.attempts_made,
                            failed_attempts: previousFailures,
                            handoffs: job.handoffs,
                        } });
                    if (!reserved.matchedCount)
                        return;
                    if (controller.signal.aborted || stopping())
                        return release(previous);
                    const Handler = QueueJobsRegisty_1.QueueJobsRegisty.getJobOrFail(job.jobclass);
                    handler = new Handler();
                    const runtime = yield ((_d = handler.retryPolicy) === null || _d === void 0 ? void 0 : _d.call(handler, job));
                    if (controller.signal.aborted || stopping())
                        return release(previous);
                    policy = QueueRetryPolicy_1.QueueRetryPolicy.resolve(job.jobclass, Handler, runtime);
                    if (job.retry_exhaustion_attempts)
                        throw new QueueRetryLimitError_1.QueueRetryLimitError("Retry exhaustion finalization pending.");
                    QueueRetryPolicy_1.QueueRetryPolicy.assertCanRun(policy, job, previousAttempts, now);
                    if (job.notification_queue_job)
                        yield QueueJobNotification_1.QueueJobNotification.start(job);
                    const result = yield ErrorHandler_1.ErrorHandler.withContext({ scope: "job", operationId: token, source: "queue.embedded", job: { id: String(job._id), number: job.number, jobclass: job.jobclass, worker: this.worker, attempt: job.attempts_made } }, () => QueueExecutionContext_1.QueueExecutionContext.run(job.execution_context, () => handler.handle(Object.assign(Object.assign({}, job), { signal: controller.signal }))));
                    const endedAt = new Date();
                    const handoff = (result === null || result === void 0 ? void 0 : result.__queue_handoff) === true;
                    if (handoff && !((_e = QueueExecutionContext_1.QueueExecutionContext.drainSignal) === null || _e === void 0 ? void 0 : _e.aborted))
                        throw new Error("Queue handoff requires a draining worker.");
                    if (handoff)
                        job.handoffs = QueueHandoff_1.QueueHandoff.release(job.handoffs, owner, endedAt);
                    const retryAt = handoff ? endedAt : (result === null || result === void 0 ? void 0 : result.__execute_again)
                        ? QueueRetryPolicy_1.QueueRetryPolicy.rescheduleAt(policy, job, job.attempts_made, result.__execute_again, endedAt)
                        : null;
                    if (job.notification_queue_job && job.notification)
                        yield NotificationService_1.NotificationService.setChangingStatus(job.notification, retryAt ? "pending" : "success");
                    const write = yield jobs.updateOne(filter, (0, QueuePolicy_1.queueOutcome)(job, {
                        status: retryAt ? "pending" : "finished",
                        not_before: retryAt,
                        ended_at: retryAt ? null : endedAt,
                        worker: null,
                        error: null,
                        attempts_made: handoff ? previousAttempts : job.attempts_made,
                        handoffs: job.handoffs,
                        handoff_count: job.handoffs.length,
                    }, handler.queueEmpty === true));
                    if (write === null || write === void 0 ? void 0 : write.matchedCount)
                        QueueMonitor_1.QueueMonitor.settled(job, now, retryAt ? "pending" : "finished", false, handler.queueEmpty === true);
                }
                catch (error) {
                    const endedAt = new Date();
                    const failures = previousFailures + 1;
                    let retryAt = policy
                        ? QueueRetryPolicy_1.QueueRetryPolicy.retryAt(policy, job, job.attempts_made, failures, error, endedAt)
                        : null;
                    let recovered = false;
                    let finalizationFailed = false;
                    const exhausted = policy && (error instanceof QueueRetryLimitError_1.QueueRetryLimitError
                        || policy.retryOn !== "never" && (error === null || error === void 0 ? void 0 : error.retryable) !== false && (policy.retryOn === "all" || (error === null || error === void 0 ? void 0 : error.retryable) === true) && !retryAt);
                    if (exhausted && (handler === null || handler === void 0 ? void 0 : handler.onRetryExhausted) && (job.retry_exhaustion_attempts || 0) < policy.maxFinalizationAttempts) {
                        job.retry_exhaustion_attempts = (job.retry_exhaustion_attempts || 0) + 1;
                        try {
                            recovered = (yield QueueExecutionContext_1.QueueExecutionContext.run(job.execution_context, () => handler.onRetryExhausted(job, error))) === "finished";
                        }
                        catch (finalizationError) {
                            yield ErrorHandler_1.ErrorHandler.report(finalizationError, { scope: "job", source: "queue.embedded.finalization", job: { id: String(job._id), jobclass: job.jobclass, worker: this.worker } });
                            finalizationFailed = true;
                            if ((finalizationError === null || finalizationError === void 0 ? void 0 : finalizationError.retryable) !== false && job.retry_exhaustion_attempts < policy.maxFinalizationAttempts) {
                                retryAt = new Date(endedAt.getTime() + policy.delaySeconds * 1000);
                            }
                        }
                    }
                    yield ErrorHandler_1.ErrorHandler.withContext({ operationId: token }, () => ErrorHandler_1.ErrorHandler.report(error, { scope: "job", source: "queue.embedded", job: { id: String(job._id), number: job.number, jobclass: job.jobclass, worker: this.worker, attempt: job.attempts_made, status: recovered ? "finished" : retryAt ? "pending" : "failed", retryAt: (retryAt === null || retryAt === void 0 ? void 0 : retryAt.toISOString()) || null } }));
                    if (job.notification_queue_job && job._notification) {
                        try {
                            yield NotificationService_1.NotificationService.setChangingStatus(job.notification || job._notification, recovered ? "success" : retryAt ? "pending" : "error", QueueJobNotification_1.QueueJobNotification.failure);
                        }
                        catch (notificationError) {
                            yield ErrorHandler_1.ErrorHandler.report(notificationError, { scope: "job", source: "queue.embedded.notification" });
                        }
                    }
                    // Handler owns log redaction. Do not persist raw exception output or credentials here.
                    const write = yield jobs.updateOne(filter, (0, QueuePolicy_1.queueOutcome)(job, {
                        status: recovered ? "finished" : retryAt ? "pending" : "failed",
                        not_before: retryAt,
                        ended_at: retryAt ? null : endedAt,
                        failed_attempts: failures,
                        worker: null,
                        retry_exhaustion_attempts: job.retry_exhaustion_attempts || 0,
                        retry_exhaustion_error: finalizationFailed ? "Queue exhaustion finalization failed. See the domain status for details." : null,
                        error: recovered ? null : retryAt ? "Queue job will be retried." : "Queue job failed or reached its retry limit. See the domain status for details.",
                    }));
                    if (write === null || write === void 0 ? void 0 : write.matchedCount)
                        QueueMonitor_1.QueueMonitor.settled(job, now, recovered ? "finished" : retryAt ? "pending" : "failed", !!retryAt);
                }
                finally {
                    clearInterval(heartbeat);
                    signal === null || signal === void 0 ? void 0 : signal.removeEventListener("abort", abort);
                }
            }));
            if (!stopping())
                slot === null || slot === void 0 ? void 0 : slot.refill();
        });
    }
}
exports.Queue = Queue;
Queue.polls = new WeakMap();
Queue.worker = "embedded-" + crypto_1.default.randomUUID();
