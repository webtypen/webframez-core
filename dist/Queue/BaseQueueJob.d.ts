import { type QueueDispatchProbe } from "./QueuePolicy";
import { type QueueJobNotificationData, type QueueJobNotificationOptions } from "./QueueJobNotification";
import { QueueJob } from "./QueueJob";
import type { QueueRetryOptions } from "./QueueRetryPolicy";
export declare class BaseQueueJob {
    static notification?: QueueJobNotificationData;
    static retry?: Partial<QueueRetryOptions>;
    /** Used by scheduled automations only. An explicit automation probe takes precedence. */
    static shouldDispatch?: QueueDispatchProbe;
    /** @deprecated Previously unused. Configure static retry or queue.jobs instead. */
    attempts: number;
    currentLog: string;
    /** A handler may flag a completed scan with no work for monitoring and retention. */
    queueEmpty?: boolean;
    handle(job: any): Promise<any>;
    retryPolicy(job: any): Promise<Partial<QueueRetryOptions> | undefined>;
    /** Called once on terminal budget exhaustion. Return "finished" if reconciliation resolved the job. */
    onRetryExhausted(job: any, error: Error): Promise<"finished" | void>;
    static create(props?: any): Promise<QueueJob>;
    static createWithNotification(props: Record<string, unknown>, options: QueueJobNotificationOptions): Promise<QueueJob>;
    setNotification(job: QueueJob, patch: Partial<QueueJobNotificationData>): Promise<void>;
    setProgress(job: QueueJob, current: number, total: number, patch?: Partial<QueueJobNotificationData>): Promise<void>;
    incrementProgress(job: QueueJob, amount?: number, patch?: Partial<QueueJobNotificationData>): Promise<void>;
    log(...args: any): this;
    /** Return only after persisting a resumable boundary during cooperative worker shutdown. */
    handoff(): {
        __queue_handoff: boolean;
    };
    getLog(): string | null;
    wait(ms: number): Promise<unknown>;
    executeAgain(value?: number, unit?: "year" | "years" | "y" | "month" | "months" | "M" | "week" | "weeks" | "w" | "day" | "days" | "d" | "hour" | "hours" | "h" | "minute" | "minutes" | "m" | "second" | "seconds" | "s"): {
        __execute_again: Date;
    };
}
