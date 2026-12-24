/// <reference types="node" />
import type { QueueAutomation, QueueDispatchProbe } from "./QueuePolicy";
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
export declare function validateAutomationOptions(automation: QueueAutomation): void;
/** Per worker, independent of job execution and persistent queue state. */
export declare class QueueAutomationGate {
    private readonly idle;
    private evaluate;
    allows(automation: ScheduledAutomation, jobType: {
        shouldDispatch?: QueueDispatchProbe;
    } | undefined, signal: AbortSignal, worker: string | null): Promise<boolean>;
}
