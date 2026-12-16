import type { Notification } from "../Notifications/Notification";
import { type NotificationDefinition, type NotificationOptions } from "../Notifications/NotificationService";
import type { QueueJob } from "./QueueJob";
export type QueueJobNotificationDetail = {
    title?: string;
    description?: string;
    fields?: {
        label: string;
        value: string | number;
    }[];
    /** Optional key for a project-specific detail renderer. */
    variant?: string;
};
export type QueueJobNotificationData = {
    title: string;
    description?: string;
    detail?: QueueJobNotificationDetail;
    progress?: {
        current: number;
        total: number;
    };
};
export type QueueJobNotificationOptions = NotificationOptions & Partial<QueueJobNotificationData>;
/** Only this presentation data is shared with the inbox. The job payload, log and exceptions stay private. */
export declare class QueueJobNotification {
    static readonly key = "queue.job";
    static readonly failure = "Der Auftrag konnte nicht abgeschlossen werden.";
    static definition(targets: string[]): NotificationDefinition;
    static merge(previous: Partial<QueueJobNotificationData>, patch: Partial<QueueJobNotificationData>): QueueJobNotificationData;
    static start(job: QueueJob): Promise<Notification>;
}
