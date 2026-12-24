import { claimJob, dispatchGrouped } from "./QueueDispatch";
import { QueueMonitor } from "./QueueMonitor";
import { queueOptions, queueOutcome, validateQueueOptions } from "./QueuePolicy";
import { verifyQueueIndexes } from "./QueueIndexes";
import { NotificationService } from "../Notifications/NotificationService";
import { QueueJobNotification } from "./QueueJobNotification";
import { QueueHandoff } from "./QueueHandoff";
import { QueueWorkerCapacity, type QueuePoolOptions } from "./QueueWorkerCapacity";
import { QueueExecutionContext } from "./QueueExecutionContext";
import { ErrorHandler } from "../ErrorHandling/ErrorHandler";
import crypto from "crypto";
import type { DocumentCollection } from "../Database/DatabaseAdapter";
import { DBConnection } from "../Database/DBConnection";
import { QueueJobsRegisty } from "./QueueJobsRegisty";
import { QueueRetryLimitError } from "./QueueRetryLimitError";
import { QueueRetryPolicy, QueueRetryOptions } from "./QueueRetryPolicy";

/** Embedded worker for applications whose database must stay in one process (e.g. DuckDB).
 * Uses the same queue_jobs records and BaseQueueJob handlers as console workers. */
export class Queue {
    private static timer: ReturnType<typeof setInterval> | undefined;
    private static running: Promise<void> | undefined;
    private static controller: AbortController | undefined;
    private static readonly polls = new WeakMap<AbortSignal, { poll: { jobs?: Promise<DocumentCollection> }; refill: () => void }>();
    private static worker = "embedded-" + crypto.randomUUID();

    private static async collection() {return (await DBConnection.getDocumentStore()).collection("queue_jobs");}

    static async enqueue(jobclass: string, props: Record<string, any> = {}) {
        QueueJobsRegisty.getJobOrFail(jobclass);
        const jobs = await this.collection();
        const id = props._id || crypto.randomUUID();
        const row = { ...props, execution_context: QueueExecutionContext.capture(), _id: id, jobclass,
            status: "pending", created_at: new Date(), not_before: null, worker: null };
        const rule = queueOptions(jobclass).deduplication;
        // An explicit ID already defines the caller's idempotency contract.
        if (rule && !props._id) return dispatchGrouped(jobs, row, rule);
        await jobs.updateOne({ _id: id }, { $setOnInsert: row }, { upsert: true });
        return jobs.findOne({ _id: id });
    }

    static start(jobclasses: string[], intervalMs = 1000) {
        if (this.timer) return;
        const controller = new AbortController();
        this.controller = controller;
        const tick = () => {
            if (controller.signal.aborted || this.running) return;
            this.running = this.runOnce(jobclasses, controller.signal)
                .catch(error => ErrorHandler.report(error, { scope: "job", source: "queue.embedded.poll", job: { worker: this.worker } }))
                .finally(() => {
                    this.running = undefined;
                });
        };
        this.timer = setInterval(tick, intervalMs);
        this.timer.unref();
        if (this.running) void this.running.then(tick, tick);
        else tick();
    }

    static async stop() {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        const controller = this.controller;
        this.controller = undefined;
        controller?.abort();
        await this.running;
    }

    /** Independent bounded worker pool. Draining stops claims and lets active jobs finish. */
    static createWorker(jobclasses: string[], options: QueuePoolOptions & { intervalMs?: number } = {}) {
        const plan = QueueWorkerCapacity.slots(options, jobclasses);
        const intervalMs = options.intervalMs ?? 1000;
        if (!Number.isFinite(intervalMs) || intervalMs < 10) {
            throw new Error("Invalid queue worker concurrency or polling interval.");
        }
        const controller = new AbortController();
        const drain = new AbortController();
        const active = new Map<number, Promise<void>>();
        let stopped = false;
        const tick = (only?: number) => {
            if (stopped || active.size >= plan.length) return;
            // Only slots admitted on this tick share lease recovery. Claims stay independent.
            const poll: { jobs?: Promise<DocumentCollection> } = {};
            for (let index = 0; index < plan.length; index++) {
                if (active.has(index) || only !== undefined && only !== index) continue;
                if (!QueueWorkerCapacity.available(options)) break;
                const reserved = plan[index];
                this.polls.set(controller.signal, { poll, refill: () => setImmediate(() => tick(index)) });
                const work = QueueExecutionContext.withDrainSignal(drain.signal, () =>
                    this.runOnce(reserved ? [reserved] : jobclasses, controller.signal))
                    .catch(error => ErrorHandler.report(error, { scope: "job", source: "queue.embedded.poll" }))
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
            stop: async ({drain: graceful = false}: {drain?: boolean} = {}) => {
                stopped = true;
                clearInterval(timer);
                drain.abort();
                if (!graceful) controller.abort();
                await Promise.all([...active.values()]);
            },
        };
    }

    private static async recoverExpiredJobs(coordinated: boolean) {
        if (coordinated) await verifyQueueIndexes();
        const jobs = await this.collection();
        await jobs.updateMany(
            { status: "running", embedded_queue: true, lease_until: { $lt: new Date() } },
            { $set: { status: "pending", worker: null, recovered: true }, $unset: { queue_slot: "" } }
        );
        return jobs;
    }

    static async runOnce(jobclasses: string[], signal?: AbortSignal) {
        const stopping = () => signal?.aborted || QueueExecutionContext.drainSignal?.aborted;
        if (stopping()) return;

        const coordinated = validateQueueOptions();
        const slot = signal && this.polls.get(signal);
        const poll = slot?.poll;
        const recovery = poll?.jobs ?? this.recoverExpiredJobs(coordinated);
        const joining = Boolean(poll?.jobs);
        if (poll) poll.jobs = recovery;
        // Only the first slot reports a shared recovery failure.
        const jobs = await (joining ? recovery.catch(() => null) : recovery);
        if (!jobs || stopping()) return;

        const now = new Date();
        const token = crypto.randomUUID();
        const job = await claimJob(jobs, {
            status: "pending", jobclass: { $in: jobclasses },
            $or: [{ not_before: null }, { not_before: { $lte: now } }],
        }, {
            status: "running", worker: this.worker, embedded_queue: true, lease_token: token,
            lease_until: new Date(Date.now() + 60000), started_at: now,
        }, coordinated);
        if (!job) return;
        const filter = { _id: job._id, lease_token: token, status: "running" };
        const release = async (restore = {}) => {
            await jobs.updateOne(filter, queueOutcome(job, {
                status: "pending", worker: null, started_at: null, lease_token: null, lease_until: null, ...restore,
            }));
        };
        if (stopping()) return release();

        await ErrorHandler.withContext({ scope: "job", operationId: token, source: "queue.embedded", job: { id: String(job._id), number: job.number, jobclass: job.jobclass, worker: this.worker, attempt: QueueRetryPolicy.attempts(job) + 1 } }, async () => {
            const controller = new AbortController();
            const abort = () => controller.abort();
            signal?.addEventListener("abort", abort, {once:true});
            if (signal?.aborted) controller.abort();
            const heartbeat=setInterval(()=>{void jobs.updateOne(filter,{$set:{lease_until:new Date(Date.now()+60000)}}).then((result:any)=>{if(!result.matchedCount)controller.abort();}).catch(()=>controller.abort());},15000);heartbeat.unref();
            const owner = { worker: this.worker, instance: this.worker, pid: process.pid, generation: this.worker };
            const previousAttempts = QueueRetryPolicy.attempts(job);
            const previousFailures = QueueRetryPolicy.failures(job);
            // A shutdown during reservation must not consume an attempt or complete a handoff.
            const previous = {
                attempts_made: previousAttempts,
                first_started_at: job.first_started_at ?? null,
                handoffs: job.handoffs ?? [],
            };
            job.handoffs = QueueHandoff.resume(job.handoffs, owner, now);
            job.first_started_at = QueueRetryPolicy.startedAt(job, now);
            job.attempts_made = previousAttempts + 1;
            let policy: QueueRetryOptions | null = null;
            let handler: any = null;
            try {
                // Persist the attempt before calling user code, including across lease recovery.
                const reserved = await jobs.updateOne(filter, { $set: {
                    first_started_at: job.first_started_at,
                    attempts_made: job.attempts_made,
                    failed_attempts: previousFailures,
                    handoffs: job.handoffs,
                } });
                if (!reserved.matchedCount) return;
                if (controller.signal.aborted || stopping()) return release(previous);
                const Handler = QueueJobsRegisty.getJobOrFail(job.jobclass);
                handler = new Handler();
                const runtime = await handler.retryPolicy?.(job);
                if (controller.signal.aborted || stopping()) return release(previous);
                policy = QueueRetryPolicy.resolve(job.jobclass, Handler, runtime);
                if (job.retry_exhaustion_attempts) throw new QueueRetryLimitError("Retry exhaustion finalization pending.");
                QueueRetryPolicy.assertCanRun(policy, job, previousAttempts, now);
                if (job.notification_queue_job) await QueueJobNotification.start(job);
                const result = await ErrorHandler.withContext({ scope: "job", operationId: token, source: "queue.embedded", job: { id: String(job._id), number: job.number, jobclass: job.jobclass, worker: this.worker, attempt: job.attempts_made } }, () => QueueExecutionContext.run(job.execution_context, () => handler.handle({ ...job, signal: controller.signal })));
                const endedAt = new Date();
                const handoff = result?.__queue_handoff === true;
                if (handoff && !QueueExecutionContext.drainSignal?.aborted) throw new Error("Queue handoff requires a draining worker.");
                if (handoff) job.handoffs = QueueHandoff.release(job.handoffs, owner, endedAt);
                const retryAt = handoff ? endedAt : result?.__execute_again
                    ? QueueRetryPolicy.rescheduleAt(policy, job, job.attempts_made, result.__execute_again, endedAt)
                    : null;
                if (job.notification_queue_job && job.notification) await NotificationService.setChangingStatus(job.notification, retryAt ? "pending" : "success");
                const write = await jobs.updateOne(filter, queueOutcome(job, {
                    status: retryAt ? "pending" : "finished",
                    not_before: retryAt,
                    ended_at: retryAt ? null : endedAt,
                    worker: null,
                    error: null,
                    attempts_made: handoff ? previousAttempts : job.attempts_made,
                    handoffs: job.handoffs,
                    handoff_count: job.handoffs.length,
                }, handler.queueEmpty === true));
                if (write?.matchedCount) QueueMonitor.settled(job, now, retryAt ? "pending" : "finished", false, handler.queueEmpty === true);
            } catch (error) {
                const endedAt = new Date();
                const failures = previousFailures + 1;
                let retryAt = policy
                    ? QueueRetryPolicy.retryAt(policy, job, job.attempts_made, failures, error, endedAt)
                    : null;
                let recovered = false;
                let finalizationFailed = false;
                const exhausted = policy && (error instanceof QueueRetryLimitError
                    || policy.retryOn !== "never" && (error as any)?.retryable !== false && (policy.retryOn === "all" || (error as any)?.retryable === true) && !retryAt);
                if (exhausted && handler?.onRetryExhausted && (job.retry_exhaustion_attempts || 0) < policy!.maxFinalizationAttempts) {
                    job.retry_exhaustion_attempts = (job.retry_exhaustion_attempts || 0) + 1;
                    try {
                        recovered = await QueueExecutionContext.run(job.execution_context, () => handler.onRetryExhausted(job, error)) === "finished";
                    } catch (finalizationError) {
                        await ErrorHandler.report(finalizationError, { scope: "job", source: "queue.embedded.finalization", job: { id: String(job._id), jobclass: job.jobclass, worker: this.worker } });
                        finalizationFailed = true;
                        if ((finalizationError as any)?.retryable !== false && job.retry_exhaustion_attempts < policy!.maxFinalizationAttempts) {
                            retryAt = new Date(endedAt.getTime() + policy!.delaySeconds * 1000);
                        }
                    }
                }
                await ErrorHandler.withContext({ operationId: token }, () => ErrorHandler.report(error, { scope: "job", source: "queue.embedded", job: { id: String(job._id), number: job.number, jobclass: job.jobclass, worker: this.worker, attempt: job.attempts_made, status: recovered ? "finished" : retryAt ? "pending" : "failed", retryAt: retryAt?.toISOString() || null } }));
                if (job.notification_queue_job && job._notification) {
                    try {
                        await NotificationService.setChangingStatus(job.notification || job._notification,
                            recovered ? "success" : retryAt ? "pending" : "error", QueueJobNotification.failure);
                    } catch (notificationError) {
                        await ErrorHandler.report(notificationError, { scope: "job", source: "queue.embedded.notification" });
                    }
                }
                // Handler owns log redaction. Do not persist raw exception output or credentials here.
                const write = await jobs.updateOne(filter, queueOutcome(job, {
                    status: recovered ? "finished" : retryAt ? "pending" : "failed",
                    not_before: retryAt,
                    ended_at: retryAt ? null : endedAt,
                    failed_attempts: failures,
                    worker: null,
                    retry_exhaustion_attempts: job.retry_exhaustion_attempts || 0,
                    retry_exhaustion_error: finalizationFailed ? "Queue exhaustion finalization failed. See the domain status for details." : null,
                    error: recovered ? null : retryAt ? "Queue job will be retried." : "Queue job failed or reached its retry limit. See the domain status for details.",
                }));
                if (write?.matchedCount) QueueMonitor.settled(job, now, recovered ? "finished" : retryAt ? "pending" : "failed", !!retryAt);
            } finally {
                clearInterval(heartbeat);
                signal?.removeEventListener("abort", abort);
            }
        });
        if (!stopping()) slot?.refill();
    }
}
