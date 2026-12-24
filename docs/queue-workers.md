# Managed queue workers

`queue:worker --worker=<key>` handles SIGTERM and SIGINT by stopping new claims and automated scheduling, then finishing the current job and persisting its result. A claim that completes after a stop request is returned to pending without executing its handler. Repeated stop signals remain graceful; SIGKILL is the explicit force operation.

The server runtime assigns `WEBFRAMEZ_QUEUE_INSTANCE` for independent status files and `WEBFRAMEZ_QUEUE_STATE_FILE` for readiness/drain telemetry. The worker configuration key still controls routing and job selection. When the managed console finishes its command/application completion hooks, it exits even if a database connection keeps Node sockets open. Run queue:worker directly under the runtime; do not nest queue:start or queue:worker:autorestart.

Automatic schedule occurrences have deterministic primary keys, preventing concurrent managed workers from creating the same occurrence twice. Existing pending jobs still use an atomic claim.

Graceful draining does not make job side effects transactional. A forcibly killed job may remain running in the database and have partially completed external work. Check its effects before manually recovering/retrying it.

## Bounded retries

Console workers and the embedded `Queue` use the same policy. Every execution is
counted before the handler runs. The persisted `attempts_made`, `failed_attempts`
and `first_started_at` survive restarts; existing execution histories are used for
legacy jobs. No migration or automatic reactivation of failed jobs is performed.

```ts
export default {
    retry: {
        maxAttempts: 100,          // All handler attempts, including executeAgain()
        maxErrorRetries: 3,        // Additional attempts after errors, across the job lifetime
        maxFinalizationAttempts: 3,
        maxAgeSeconds: 86400,      // Since first execution, not a future not_before date
        retryOn: "retryable",      // "retryable", "all", or "never"
        delaySeconds: 30,
        backoffMultiplier: 2,
        maxDelaySeconds: 300,
    },
    jobs: {
        ExternalStatusPollJob: {
            retry: {
                maxAttempts: 54,
                maxErrorRetries: 53,
                maxAgeSeconds: 7 * 86400,
                stages: [
                    { attempts: 3, delaySeconds: 0 },
                    { attempts: 2, delaySeconds: 10 },
                    { attempts: 5, delaySeconds: 30 },
                    { attempts: 10, delaySeconds: 60 },
                    { attempts: 10, delaySeconds: 300 },
                    { attempts: 10, delaySeconds: 900 },
                    { attempts: 14, delaySeconds: 43200 },
                ],
            },
        },
    },
    workers: { worker_1: { is_active: true } },
};
```

The seven-day staged policy above is an illustrative application override, not a
payment-provider recommendation or Core default. Choose limits for the actual
workflow; bank debit settlement can outlast a generic job's 24-hour default.

The first stage includes the initial execution: three immediate attempts means
one initial execution and two retries. Stages apply to both errors and
`executeAgain()`. They set the minimum delay before the **next** attempt; a longer
explicit delay requested by the handler is preserved. Use `executeAgain(0)` to
follow the configured stages. Without stages, error retries use capped exponential
backoff, and explicit reschedules have a minimum delay of one second. Stages also
cap total attempts at their summed attempt count. All limits must be finite;
zero, negative, fractional or infinite limits are rejected (`maxErrorRetries: 0`
is supported). Repeated automation occurrences are independent jobs.

Only errors with `retryable === true` are retried by default. `retryOn: "all"` opts
into retrying unmarked errors; `retryable === false` always prevents an error retry.
`retryOn: "never"` disables error retries but does not disable bounded
`executeAgain()` polling. Retries do not undo side effects; use "all" only for
handlers that can safely run again. Notifications remain pending until success or
terminal failure.

Precedence, from lowest to highest: built-in defaults, `queue.retry`, the handler's
`static retry`, `queue.jobs[JobClass].retry`, and the optional asynchronous
`retryPolicy(job)` result. The latter can resolve tenant-specific limits and an
absolute `deadlineAt: Date`. `maxAgeSeconds` and `deadlineAt` are both enforced.
The worker wakes at a deadline even if the next configured delay would overshoot
it. Limits are checked again before executing the handler.

On budget/deadline exhaustion, the worker calls `onRetryExhausted(job, error)` if
provided. This is the extension point for domain reconciliation or cleanup. Return
`"finished"` when a final reconciliation resolves the job; otherwise it ends as
`failed`. A failing finalizer is attempted at most `maxFinalizationAttempts` times,
with `delaySeconds` between calls, without rerunning the handler. An error marked
`retryable: false` stops finalization immediately. A finalization error is retained
in `retry_exhaustion_error` for investigation. This is bounded best-effort cleanup,
not an atomic transaction with an external payment provider.

The old instance property `BaseQueueJob.attempts` was not used by workers and is
deprecated. Use the policy fields above. Changing the policy affects the next
claim; already scheduled jobs are not proactively woken when configuration changes.

## Upgrades and recovery of long-running polls

A handler that returns `executeAgain()` has completed an execution successfully,
but the job remains `pending`. These executions consume `maxAttempts`; only failed
executions consume the separate error allowance. A provider's `processing` state
therefore need not represent a failed payment or a failed queue execution.

Before enabling finite limits on existing queues, account for their persisted
history. `attempts_made` is at least the execution history length, and the earliest
recorded execution bounds age. Small new stage totals can reject a legacy job even
when its provider workflow is healthy. An application-specific `deadlineAt` based
on the original domain record prevents recreating a job from extending that window.

For a failed job that is safe to resume:

1. Verify the external operation's current state and identity. Check for active
   sibling jobs and partially completed effects.
2. Deploy the corrected policy to every eligible worker before releasing the job.
3. Check both the attempt budget and age/deadline, including stage totals.
4. Atomically change only the intended still-failed job to `pending` and set its
   next execution date. Core's `QueueJob.findOneAndUpdate(filter, update)` supports
   a conditional single-record update; include identity and expected state in the
   filter. If an exhausted job is intentionally returned to normal handling,
   reset `retry_exhaustion_attempts` to zero and `retry_exhaustion_error` to null;
   otherwise the worker resumes finalization instead of calling the handler.
5. Preserve original timestamps, counters and execution history, record the reason
   for recovery, and verify the first execution and its next scheduled date.

Do not reset histories to bypass limits, automatically resume all failed jobs, or
create another external operation as part of recovery. Finalizers may have domain
side effects, so inspect them before retrying. Error capture and the Server Manager
error group's status are separate from job recovery: see [Error reporting](errors.md).

## Embedded worker pools

`Queue.createWorker(jobClasses, {concurrency: 2, intervalMs: 1000})` starts an
independent bounded pool using the same atomic claims and renewable leases as
`Queue.runOnce`. `await worker.stop({drain: true})` stops new claims and waits for
active handlers; `worker.stop()` aborts that pool's handlers. Pools do not share
abort controllers. Host-wide resource limits remain the application's concern.

Dedicated workers with an explicit `jobclasses` allowlist may set
`includeBackupJobs: false` to prevent the automatic addition of `BackupRunJob`.
This keeps long backups out of a latency-sensitive worker. Existing workers keep
the previous default; explicitly listed backup jobs remain allowed.

### Server-owned execution context

`QueueExecutionContext.run(context, callback)` carries JSON-serializable server-owned
attribution through asynchronous calls. Jobs saved via `QueueJob.save()` or
`Queue.enqueue()` capture it in `execution_context`; console and embedded workers
restore it for handlers and retry-exhaustion callbacks. Child jobs inherit it.
`QueueExecutionContext.capture()` returns a detached snapshot. Do not populate this
field from client payloads or treat it as authorization: reload the referenced
account and current permissions before protected effects. Raw database inserts
must explicitly capture the context when used instead of the queue APIs.

## Private job progress

Initialize notifications in the API and worker, and register the handler with the queue as usual.
Use server-authorized recipient IDs. Pass only public text and counters to the notification.

```ts
class ReportJob extends BaseQueueJob {
    static notification = { title: "Bericht", detail: { title: "Bericht erstellen", variant: "report" } };

    async handle(job: QueueJob) {
        for (const id of job.ids) {
            await writeReport(id);
            await this.incrementProgress(job);
        }
        await this.setNotification(job, { description: "Berichte erstellt" });
    }
}

await ReportJob.createWithNotification({ ids }, {
    target: "user", target_id: user._id, progress: { current: 0, total: ids.length },
    detail: { fields: [{ label: "Zeitraum", value: "Mai" }] },
});
```

Per-run options override class defaults. Use a positive integer total and await updates in order.
Omit progress for an unknown total or call `await this.setProgress(job, current, total, patch)`
to initialize it or resume from a checkpoint. Pass an optional presentation patch as the third
argument of `incrementProgress(job, 1, patch)`. The worker manages pending, running, retry and
terminal states. The built-in `queue.job` inbox type skips outbound channels, stores no job
payload, and emits standard target-scoped invalidations. Use `baseData` for trusted scope fields.
The Native Design Suite bell and list open the detail modal automatically.

## Scheduling, capacity and history

Console workers check for new work immediately after persisting a result. An empty
poll waits 250 ms, then 500 ms, then at most one second by default. Configure
`workers.<key>.minIdleMs` and `maxIdleMs` between 10 and 60000 ms. A claim resets
the delay. Signals still wake idle workers. Embedded pools created with
`Queue.createWorker` refill a used slot immediately and retain their configured
idle interval. The legacy `Queue.start` timer keeps its explicit cadence.

### Scheduled availability checks

An automation can declare a synchronous or asynchronous `shouldDispatch` function.
The scheduler prefers the callback on the automation entry, then the static
method on the registered job class. Without either it dispatches as usual.
Calls to `Queue.enqueue`, `BaseQueueJob.create`, retries and manual execution
bypass this scheduler check.

The probe receives `{ jobclass, identifier, scheduledAt, payload, signal, setNextDueAt? }`.
Return false to skip both the job and its history. A thrown error is reported and
falls back to the original durable job so a failed probe cannot silently lose work.
Use only bounded, read-only availability checks. Each scheduler replica may run
the check. The handler must still validate permissions, acquire its domain claim
and recheck the work. Include recovery work and pending finalization in the probe.
The callback never enters the stored job. Existing automations keep their behavior.
The existing `catchUp: "latest"` on second intervals selects missed schedule times
within one scheduler pass. The queue key below also combines separate dispatches.

Use the exported `QueueAutomation` and `QueueExecution` types for checked schedules.
For example, a cleanup job can return the earliest available batch time from
one indexed read.

```ts
import { BaseQueueJob, type QueueAutomation, type QueueDispatchContext } from "@webtypen/webframez-core";

class CleanupJob extends BaseQueueJob {
    static async shouldDispatch(context: QueueDispatchContext) {
        const due = await cleanup.firstPendingDate(context.signal);
        if (!due) return false;
        if (+due <= Date.now()) return true;
        context.setNextDueAt?.(due);
        return false;
    }

    async handle() {
        await cleanup.processDueBatch();
    }
}

const automation: QueueAutomation = {
    jobclass: CleanupJob.name,
    executions: [["every_x_secs", 10, { catchUp: "latest" }]],
    probeTimeoutMs: 2000,
    idleBackoff: { multiplier: 2, maxSeconds: 120 },
};
```

The optional timeout covers the probe only. Use an integer from 1 to 2147483647
milliseconds. A timeout aborts its signal, reports the error and falls back
to dispatch. Shutdown interrupts the wait and prevents dispatch. Pass the
signal to cooperative operations and bound database reads separately.
Timed second-interval checks run before slower checks due in the same pass.

Idle backoff is off by default. For seconds and minutes, each empty result
multiplies the previous interval by a finite factor greater than one, up to
`maxSeconds` (positive whole seconds). The example checks at 0, 20, 60, 140
and 260 seconds when continuously empty. Pauses round down to whole intervals.
The earliest `setNextDueAt(date)` hint shortens the pause to the first regular
tick at or after that date. It cannot postpone a check or add a new tick.
Calendar schedules keep every occurrence. Each worker tracks pauses separately
per automation entry, class, identifier and interval. Work, errors and process
restarts restore the normal cadence.

New work can arrive during an idle pause. Use backoff only when the application
can tolerate that delay. Leave it disabled for time-critical scans where another
producer can move a deadline earlier.

### Optional shared queue policies

```ts
export default {
    monitoring: true,
    retention: { finishedDays: 14, failedDays: 30, canceledDays: 7, emptyJobsDays: 1 },
    jobs: {
        Scan: {
            concurrency: 1,
            recovery: "retry",
            maxRecoveries: 1,
            retention: true,
            deduplication: { mode: "latest", key: "shared-scan" },
        },
        RefreshIndex: {
            deduplication: {
                mode: "debounce",
                key: (job: any) => JSON.stringify([job.payload.tenantId, job.payload.recordId]),
                delaySeconds: 10,
                maxWaitSeconds: 60,
            },
        },
    },
    workers: {
        background: {
            is_active: true,
            concurrency: 2,
            reservedSlots: { Scan: 1 },
            leaseSeconds: 60,
            jobclasses: ["Scan", "RefreshIndex"],
            includeBackupJobs: false,
            automation: [{
                jobclass: "Scan",
                identifier: "shared-scan",
                executions: [["every_x_secs", 10, { catchUp: "latest" }]],
                shouldDispatch: () => scanner.hasPendingWork(),
            }],
        },
    },
};
```

The optional per-class concurrency limit (1–32) spans every participating process
that shares the database. The per-worker setting caps all handlers in that
process. A full class leaves other eligible classes available. Internal parallel
work in a handler remains the application's responsibility.

`reservedSlots` dedicates some of those slots to a specific job class. The
example leaves one shared slot and one slot exclusively for Scan. Shared slots
can also handle Scan if the class limit permits. A reserved slot can stay idle
while other work waits. Both managed workers and `Queue.createWorker` validate
positive integer counts, routing and room for other classes. An unrestricted
worker always needs at least one shared slot. A reservation cannot override
resource limits, an occupied class slot or a key held for review. Existing
workers default to one shared slot.

Use grouping only for interchangeable work. Keys include the class, target
worker, execution context, mode and configured business key. Include any tenant,
resource and authorization boundary absent from the trusted execution context
in the business key. Use a constant only for genuinely shared scans.

- `unique` keeps the first job and ignores matching requests until it settles.
- `latest` replaces a waiting payload and preserves the original ID, creation time
  and queue position. While a job runs, at most one successor waits. Retries,
  reschedules and handoffs keep ownership ahead of that successor.
- `debounce` applies the same rules and resets the delay up to the configured
  maximum measured from the first request. The maximum bounds delay added by
  debouncing. Worker availability and outstanding retries can add more latency.

Grouping covers scheduler entries, `BaseQueueJob.create` and `Queue.enqueue`.
Explicit caller IDs retain their existing idempotency contract. Notification
initialization and direct model or database writes bypass grouping. All claimed
jobs are subject to configured class limits. Grouped dispatch returns the
effective row, which can be a previously created job.

### Indexes and upgrades

1. Merge the exported `queueIndexes` entries (`collection`, `key`, `options`) into
   the host's MongoDB index catalog. Reconcile equivalent existing indexes by
   definition. Use the host's normal index installation command. Core performs
   no automatic DDL. Keep the processing indexes even with retention enabled.
   If the host already indexes pending jobs by priority and creation time,
   automated jobs by key, and job numbers in descending order, merge only
   `queuePolicyIndexes`. This subset adds the depth, TTL, manual review and
   three reservation indexes without conflicting with existing names such as `job_number_desc`.
   For catalogs that store options beside the key, use
   `queuePolicyIndexes.map(({ key, options }) => ({ key, ...options }))`
   inside the `queue_jobs` collection.
2. Upgrade all consumers and producers before enabling coordination. Keep old
   policies until older workers drain. All replicas must share the same policies.
   Per-class limits require the sparse unique `queue_slot` index. Grouping uses
   `queue_waiting` and, for latest and debounce, `queue_active`. Core verifies
   required unique indexes once per client and rejects unsupported coordination
   instead of relying on process-local checks. Plain jobs and dispatch probes
   require no new coordination indexes. Workers restricted to unrelated
   classes keep their single atomic claim even when other workers use class
   limits or grouping. Drain grouped work before removing or
   changing its policy.
3. Enable retention only on selected technical job classes. `retention: true`
   uses the defaults in the example, optionally overridden by `queue.retention`.
   A per-class object overrides individual durations. Use positive whole days
   up to 36500. A successful handler can set `this.queueEmpty = true` to select
   the short empty-scan window. Only terminal writes stamp `queue_expires_at`.
   MongoDB's partial TTL index expires those documents asynchronously. Existing
   history remains unchanged. Keep jobs used for business history, audit or
   long-lived idempotency outside retention.
4. Embedded workers retain their existing lease recovery. A managed job without
   a recovery policy follows the legacy path and can remain running after a hard
   crash. Verify its owner and effects before manual reconciliation. Use
   `queueOutcome(row, {status: "failed", ended_at: new Date()})` with the
   expected ID, status and owner in the update filter to release reservations.

### Opting into managed crash recovery

Set `queue.jobs.<class>.recovery` on all producers and workers for that class.
Only new managed claims get a lease. Existing rows without a lease stay untouched.
A managed worker checks at most 50 expired claims for its worker key at startup
and on every heartbeat interval. Each active owner renews its own token every
third of `workers.<key>.leaseSeconds`, at most 15 seconds apart. The default
lease is 60 seconds. Valid durations are whole seconds from 3 to 86400.
Allow headroom for database latency, clock skew and event-loop pauses.

- `"manual"` sends expired attempts to review. Use this for external effects
  such as sending messages, billing or publishing.
- `"retry"` allows recovery on the same row for durably idempotent handlers.
  The default is one recovery per row. Set `maxRecoveries` from 1 to 100.
  Admission is atomic. Before admission, the stale owner cannot start a reclaimed
  job. After admission, automatic recovery requires a confirmed dead PID on the
  same host. Use unique hostnames per PID namespace. An unknown or live owner,
  a notification job, changed policy or exhausted budget requires review.
  Existing retry and age limits still apply. The normal handler retry policy
  is separate, so configure it to match the job's external effects.

Owner tokens protect heartbeat, admission and outcome writes. Lease loss signals
`QueueExecutionContext.drainSignal` so a handler can stop starting more work.
Effects already sent to another system need their own idempotency key.
A failed success acknowledgement is checked against the same token. A committed
outcome survives. When the still-running row can be marked, it goes to review.
If storage is unavailable, the outstanding lease governs crash recovery.

An unresolved row has `status: "failed"` and `queue_review`. It keeps its
grouping key, releases the class slot and has no expiry. A grouped successor
waits until review is complete. Query `{"queue_review.requested_at": {$exists: true}}`
using the sparse `queue_review` index. After verifying the owner has stopped
and checking the external outcome, resolve the exact review once.

```ts
import { DBConnection, resolveQueueReview } from "@webtypen/webframez-core";

const jobs = (await DBConnection.getDocumentStore()).collection("queue_jobs");
const resolved = await resolveQueueReview(jobs, row._id, row.queue_review.token, "finished");
```

Use `"failed"` for a terminal failure or `"pending"` only after verifying that
another attempt is safe. A stale token returns `false`. Reconcile external
notifications separately. Drain all attempts and resolve open reviews before
removing a policy or changing worker routing.

### Monitoring and local verification

`queue:status --jobs` reports pending, delayed (a subset of pending) and running
counts by class from one on-demand query, plus local worker instances and their
slot usage. `oldestReadyMs` excludes time before eligibility. `oldestRunningMs`,
`occupiedSlots`, `classLimit`, `blockedByLimit` and `expiredLeases` show where
work is waiting. With recovery enabled, `awaitingReview` includes unresolved
rows even after a restart.

Set `queue.monitoring: true` to include process-local attempt counts, duration,
error fraction, retries, empty scans, negative checks, deferred checks, probe
errors and timeouts, grouped dispatches, blocked claims and recovery counts.
`probeAverageMs`, `probeMaxMs` and `probeP95Ms` cover actual checks.
`waitP95Ms` measures eligible queue wait. A handler can report domain delay
once on first admission via `QueueMonitor.schedulerDelay(jobclass, delayMs)`.
The result appears as `schedulerDelayP95Ms`. Each percentile uses the latest
256 valid samples. Counters start at process boot. Only local dispatches count
in the producer's snapshot. `QueueMonitor.snapshot()` and `QueueMonitor.depth()`
expose both views. Neither includes payloads, job IDs or business keys.
The existing call-metrics protocol remains independent.

Run `npm run build` then `npm test`. For the coordination integration test, make
the MongoDB Node driver available in the test environment and set
`WFZ_QUEUE_TEST_MONGO_URL` to a loopback URL of the form
`mongodb://127.0.0.1:PORT/`. The test creates and removes a random database.
