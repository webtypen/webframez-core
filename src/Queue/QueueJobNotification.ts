import type { Notification } from "../Notifications/Notification";
import { NotificationService, type NotificationDefinition, type NotificationOptions } from "../Notifications/NotificationService";
import type { QueueJob } from "./QueueJob";

export type QueueJobNotificationDetail = {
    title?: string;
    description?: string;
    fields?: { label: string; value: string | number }[];
    /** Optional key for a project-specific detail renderer. */
    variant?: string;
};

export type QueueJobNotificationData = {
    title: string;
    description?: string;
    detail?: QueueJobNotificationDetail;
    progress?: { current: number; total: number };
};

export type QueueJobNotificationOptions = NotificationOptions & Partial<QueueJobNotificationData>;

/** Only this presentation data is shared with the inbox. The job payload, log and exceptions stay private. */
export class QueueJobNotification {
    static readonly key = "queue.job";
    static readonly failure = "Der Auftrag konnte nicht abgeschlossen werden.";

    static definition(targets: string[]): NotificationDefinition {
        return {
            key: this.key, targets, mode: "changing",
            getTitle: async entry => entry.queue_job?.title ?? null,
            getDescription: async entry => entry.queue_job?.description ?? null,
        };
    }

    static merge(previous: Partial<QueueJobNotificationData>, patch: Partial<QueueJobNotificationData>): QueueJobNotificationData {
        const title = (patch.title ?? previous.title)?.trim();
        if (!title) throw new Error("Queue notification requires a title.");
        const progress = patch.progress ?? previous.progress;
        if (progress && (!Number.isSafeInteger(progress.current) || !Number.isSafeInteger(progress.total)
            || progress.total < 1 || progress.current < 0 || progress.current > progress.total)) {
            throw new RangeError("Invalid queue notification progress.");
        }
        const detail = patch.detail || previous.detail ? { ...previous.detail, ...patch.detail } : undefined;
        return { title, description: patch.description ?? previous.description, detail, progress };
    }

    static async start(job: QueueJob): Promise<Notification> {
        if (!job._notification) throw new Error("Notification queue-job has no notification reference.");
        const entry = await NotificationService.getNotification(job._notification);
        if (entry._queue_job && String(entry._queue_job) !== String(job._id)) {
            throw new Error("Notification belongs to another job.");
        }
        const context = await NotificationService.resolveTarget({ target: entry.target!, target_id: entry.target_id! });
        if (!context?.targetModel) throw new Error("Notification queue-job references a missing target.");
        NotificationService.attachTargetModel(entry, context.targetModel);
        job.notification = entry;
        await NotificationService.setChangingStatus(entry, "running");
        return entry;
    }
}
