import { Config } from "../Config";
import type { QueueRetryOptions } from "./QueueRetryPolicy";

export interface QueueRetention {
    finishedDays?: number;
    failedDays?: number;
    canceledDays?: number;
    emptyJobsDays?: number;
}

export type QueueDeduplication = {
    key: string | ((job: Record<string, any>) => string);
} & ({ mode: "unique" | "latest" } | { mode: "debounce"; delaySeconds: number; maxWaitSeconds: number });

export interface QueueJobOptions {
    retry?: Partial<QueueRetryOptions>;
    /** Managed worker crash handling. Only retry handlers with durable idempotency. */
    recovery?: "manual" | "retry";
    maxRecoveries?: number;
    concurrency?: number;
    deduplication?: QueueDeduplication;
    retention?: boolean | QueueRetention;
}

export interface QueueDispatchContext {
    jobclass: string;
    identifier: string | null;
    scheduledAt: Date;
    payload: any;
    signal: AbortSignal;
    /** Shorten an idle pause to the first regular occurrence at or after this date. */
    setNextDueAt?: (date: Date) => void;
}

export type QueueDispatchProbe = (context: QueueDispatchContext) => boolean | Promise<boolean>;

export interface QueueIdleBackoff {
    multiplier: number;
    maxSeconds: number;
}

export interface QueueExecutionOptions {
    identifier?: string;
    payload?: unknown;
}

type Weekday = "mondays" | "tuesdays" | "wednesdays" | "thursdays" | "fridays" | "saturdays" | "sundays";

export type QueueExecution =
    | readonly ["every_x_secs", number, (QueueExecutionOptions & { catchUp?: "latest" })?]
    | readonly ["every_x_mins", number, QueueExecutionOptions?]
    | readonly ["every_hour", number?, QueueExecutionOptions?]
    | readonly ["daily" | Weekday, string, QueueExecutionOptions?]
    | readonly ["monthly", number, string, QueueExecutionOptions?];

export interface QueueAutomation {
    jobclass: string;
    identifier?: string;
    executions: readonly QueueExecution[];
    priority?: number;
    payload?: unknown;
    data?: unknown;
    shouldDispatch?: QueueDispatchProbe;
    probeTimeoutMs?: number;
    idleBackoff?: QueueIdleBackoff;
}

export const technicalQueueRetention: Required<QueueRetention> = {
    finishedDays: 14, failedDays: 30, canceledDays: 7, emptyJobsDays: 1,
};

export function queueOptions(jobclass: string): QueueJobOptions {
    return Config.get("queue.jobs")?.[jobclass] || {};
}

function retention(options: QueueJobOptions) {
    if (!options.retention) return;
    return { ...technicalQueueRetention, ...Config.get("queue.retention"),
        ...(options.retention === true ? {} : options.retention) };
}

export function requiresQueueCoordination(jobclasses?: readonly string[]) {
    const policies: Record<string, QueueJobOptions> = Config.get("queue.jobs") || {};
    return Object.entries(policies).some(([name, options]) =>
        (options?.concurrency || options?.deduplication) && (!jobclasses || jobclasses.includes(name)));
}

export function requiresManagedRecovery(jobclasses?: readonly string[] | null) {
    const policies: Record<string, QueueJobOptions> = Config.get("queue.jobs") || {};
    return Object.entries(policies).some(([name, options]) => options?.recovery && (!jobclasses || jobclasses.includes(name)));
}

export function validateQueueOptions() {
    const policies: Record<string, QueueJobOptions> = Config.get("queue.jobs") || {};
    for (const [name, options] of Object.entries(policies)) {
        if (!options) continue;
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

/** Terminal updates release both reservations in the same write as the outcome.
 * A rescheduled job keeps its key but releases its class slot. */
export function queueOutcome(job: any, values: Record<string, any>, empty = false) {
    const unset: Record<string, string> = {};
    if (job.queue_lease) unset.queue_lease = "";
    if (job.queue_slot) unset.queue_slot = "";
    if (["finished", "failed", "canceled"].includes(values.status)) {
        if (job.queue_active) unset.queue_active = "";
        if (job.queue_waiting) unset.queue_waiting = "";
        const policy = retention(queueOptions(job.jobclass));
        if (policy) {
            const days = values.status === "failed" ? policy.failedDays : values.status === "canceled" ? policy.canceledDays
                : empty ? policy.emptyJobsDays : policy.finishedDays;
            if (values.ended_at instanceof Date && Number.isSafeInteger(days) && days > 0 && days <= 36500) {
                values.queue_expires_at = new Date(+values.ended_at + days * 86400000);
            }
        }
    }
    return { $set: values, ...(Object.keys(unset).length ? { $unset: unset } : {}) };
}
