/// <reference types="node" />
import type { QueueRetryOptions } from "./QueueRetryPolicy";
export interface QueueRetention {
    finishedDays?: number;
    failedDays?: number;
    canceledDays?: number;
    emptyJobsDays?: number;
}
export type QueueDeduplication = {
    key: string | ((job: Record<string, any>) => string);
} & ({
    mode: "unique" | "latest";
} | {
    mode: "debounce";
    delaySeconds: number;
    maxWaitSeconds: number;
});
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
export type QueueExecution = readonly ["every_x_secs", number, (QueueExecutionOptions & {
    catchUp?: "latest";
})?] | readonly ["every_x_mins", number, QueueExecutionOptions?] | readonly ["every_hour", number?, QueueExecutionOptions?] | readonly ["daily" | Weekday, string, QueueExecutionOptions?] | readonly ["monthly", number, string, QueueExecutionOptions?];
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
export declare const technicalQueueRetention: Required<QueueRetention>;
export declare function queueOptions(jobclass: string): QueueJobOptions;
export declare function requiresQueueCoordination(jobclasses?: readonly string[]): boolean;
export declare function requiresManagedRecovery(jobclasses?: readonly string[] | null): boolean;
export declare function validateQueueOptions(): boolean;
/** Terminal updates release both reservations in the same write as the outcome.
 * A rescheduled job keeps its key but releases its class slot. */
export declare function queueOutcome(job: any, values: Record<string, any>, empty?: boolean): {
    $unset?: Record<string, string> | undefined;
    $set: Record<string, any>;
};
export {};
