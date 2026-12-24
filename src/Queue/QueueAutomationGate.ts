import { ErrorHandler } from "../ErrorHandling/ErrorHandler";
import { QueueMonitor } from "./QueueMonitor";
import type { QueueAutomation, QueueDispatchContext, QueueDispatchProbe } from "./QueuePolicy";

export type ScheduledAutomation = QueueAutomation & {
    automationIndex: number;
    _execution: {
        key: string;
        type: string;
        value: any;
        identifier: string | null;
        scheduled_at: Date;
        payload: any;
    };
};

type IdleState = { delay: number; until: number };

export function validateAutomationOptions(automation: QueueAutomation) {
    const { probeTimeoutMs: timeout, idleBackoff: backoff } = automation;
    if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647)) {
        throw new Error("Invalid queue probeTimeoutMs for " + automation.jobclass);
    }
    if (backoff !== undefined && (!backoff || !Number.isFinite(backoff.multiplier) || backoff.multiplier <= 1
        || !Number.isSafeInteger(backoff.maxSeconds) || backoff.maxSeconds < 1)) {
        throw new Error("Invalid queue idleBackoff for " + automation.jobclass);
    }
}

/** Per worker, independent of job execution and persistent queue state. */
export class QueueAutomationGate {
    private readonly idle = new Map<string, IdleState>();

    private async evaluate(probe: QueueDispatchProbe, context: QueueDispatchContext, timeout?: number) {
        const start = performance.now();
        const drain = context.signal;
        const controller = timeout === undefined ? undefined : new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stop: () => void;
        const interrupted = new Promise<boolean>((resolve, reject) => {
            stop = () => {
                resolve(false);
                controller?.abort();
            };
            drain.addEventListener("abort", stop, { once: true });
            if (timeout !== undefined) {
                timer = setTimeout(() => {
                    QueueMonitor.count(context.jobclass, "probeTimeouts");
                    reject(new Error("Queue probe timed out after " + timeout + " ms"));
                    controller?.abort();
                }, timeout);
            }
        });
        try {
            // A probe that ignores its signal cannot block graceful shutdown or perform a late dispatch.
            return await Promise.race([interrupted, probe({ ...context, signal: controller?.signal ?? drain })]);
        } finally {
            QueueMonitor.probed(context.jobclass, Math.round((performance.now() - start) * 100) / 100);
            if (timer) clearTimeout(timer);
            drain.removeEventListener("abort", stop!);
        }
    }

    async allows(automation: ScheduledAutomation, jobType: { shouldDispatch?: QueueDispatchProbe } | undefined,
        signal: AbortSignal, worker: string | null) {
        if (signal.aborted) return false;
        const probe = automation.shouldDispatch?.bind(automation) ?? jobType?.shouldDispatch?.bind(jobType);
        if (!probe) return true;

        const { jobclass, idleBackoff, _execution: execution } = automation;
        const { type, value, identifier, scheduled_at: scheduledAt } = execution;
        const interval = type === "every_x_secs" ? value * 1000 : type === "every_x_mins" ? value * 60000 : 0;
        // Calendar schedules must never lose a distinct occurrence. Keys exclude the timestamp and payload.
        const key = idleBackoff && interval > 0
            ? JSON.stringify([automation.automationIndex, jobclass, identifier, type, value]) : undefined;
        const previous = key && this.idle.get(key);
        if (previous && +scheduledAt < previous.until) {
            QueueMonitor.count(jobclass, "backedOff");
            return false;
        }
        if (key) this.idle.delete(key);

        let nextDue = Infinity;
        try {
            const ready = await this.evaluate(probe, {
                jobclass, identifier, scheduledAt, payload: execution.payload, signal,
                setNextDueAt: !key ? undefined : date => {
                    if (!(date instanceof Date) || !Number.isFinite(+date)) throw new Error("Invalid queue probe due date");
                    nextDue = Math.min(nextDue, +date);
                },
            }, automation.probeTimeoutMs);
            if (signal.aborted) return false;
            if (ready) return true;
            QueueMonitor.count(jobclass, "skipped");
            if (key && idleBackoff) {
                const delay = Math.min(idleBackoff.maxSeconds * 1000, (previous ? previous.delay : interval) * idleBackoff.multiplier);
                // Round down to whole schedule intervals so the cap never adds an extra tick.
                const pause = Math.floor(delay / interval) * interval;
                this.idle.set(key, { delay, until: Math.min(+scheduledAt + pause, nextDue) });
            }
            return false;
        } catch (error) {
            if (signal.aborted) return false;
            QueueMonitor.count(jobclass, "probeErrors");
            await ErrorHandler.report(error, { scope: "command", source: "queue.worker.shouldDispatch", metadata: { worker, jobclass } });
            // Preserve the durable job on probe failure. Its handler rechecks access and eligibility.
            return !signal.aborted;
        }
    }
}
