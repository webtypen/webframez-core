import { dispatchGrouped } from "./QueueDispatch";
import { queueOptions, type QueueDispatchProbe } from "./QueuePolicy";
import { QueueExecutionContext } from "./QueueExecutionContext";
import { DBConnection } from "../Database/DBConnection";
import { NotificationService } from "../Notifications/NotificationService";
import { QueueJobNotification, type QueueJobNotificationData, type QueueJobNotificationOptions } from "./QueueJobNotification";
import moment from "moment";
import { QueueJob } from "./QueueJob";
import type { QueueRetryOptions } from "./QueueRetryPolicy";

export class BaseQueueJob {
    static notification?: QueueJobNotificationData;
    static retry?: Partial<QueueRetryOptions>;
    /** Used by scheduled automations only. An explicit automation probe takes precedence. */
    declare static shouldDispatch?: QueueDispatchProbe;
    /** @deprecated Previously unused. Configure static retry or queue.jobs instead. */
    attempts: number = 3;
    currentLog = "";
    /** A handler may flag a completed scan with no work for monitoring and retention. */
    queueEmpty?: boolean;

    async handle(job: any): Promise<any> {}

    async retryPolicy(job: any): Promise<Partial<QueueRetryOptions> | undefined> {
        return undefined;
    }

    /** Called once on terminal budget exhaustion. Return "finished" if reconciliation resolved the job. */
    async onRetryExhausted(job: any, error: Error): Promise<"finished" | void> {}

    static async create(props?: any) {
        const last = await QueueJob.where("number", "=", { $gte: 0 }).orderBy("number", "DESC").first();

        const job = new QueueJob();
        job.number = last && last.number ? last.number + 1 : 1;
        job.jobclass = this.name;
        job.status = "pending";
        job.created_at = new Date();
        if (props) {
            for (let key in props) {
                job[key] = props[key];
            }
        }
        const rule = queueOptions(this.name).deduplication;
        if (rule && job.status === "pending" && !job._id && !job.notification_queue_job) {
            const jobs = (await DBConnection.getDocumentStore()).collection("queue_jobs");
            const row = await dispatchGrouped(jobs, {
                ...props, jobclass: this.name, number: job.number, status: job.status, created_at: job.created_at,
                _id: await DBConnection.objectId(), execution_context: QueueExecutionContext.capture(),
            }, rule);
            return DBConnection.mapDataToModel(QueueJob, row) as QueueJob;
        }
        await job.save();
        return job;
    }

    static async createWithNotification(props: Record<string, unknown>, options: QueueJobNotificationOptions) {
        const queue_job = QueueJobNotification.merge(this.notification || {}, options);
        const job = await this.create({ ...props, status: "initializing", notification_queue_job: true, notification_key: QueueJobNotification.key });
        let entry;
        try {
            // Operational inbox updates must not trigger outbound mail or push channels.
            entry = await NotificationService.create(QueueJobNotification.key, {}, {
                ...options,
                baseData: {
                    ...options.baseData, _queue_job: job._id, queue_job,
                    output_channels_finished_at: new Date(),
                },
            });
            if (!entry) throw new Error("Missing queue-job notification.");
            job._notification = entry._id;
            job.status = "pending";
            await job.save();
            return job;
        } catch (error) {
            job.status = "failed";
            job.ended_at = new Date();
            await job.save();
            if (entry) await NotificationService.setChangingStatus(entry, "error");
            throw error;
        }
    }

    async setNotification(job: QueueJob, patch: Partial<QueueJobNotificationData>) {
        if (!job.notification) throw new Error("Use createWithNotification to report progress.");
        await NotificationService.updateQueueJob(job.notification, patch);
    }

    async setProgress(job: QueueJob, current: number, total: number, patch: Partial<QueueJobNotificationData> = {}) {
        await this.setNotification(job, { ...patch, progress: { current, total } });
    }

    async incrementProgress(job: QueueJob, amount = 1, patch: Partial<QueueJobNotificationData> = {}) {
        const progress = job.notification?.queue_job?.progress;
        if (!progress) throw new Error("Initialize progress with a total before incrementing.");
        await this.setProgress(job, progress.current + amount, progress.total, patch);
    }

    log(...args: any) {
        let temp = "";
        if (args) {
            for (let entry of args) {
                if (entry === undefined || entry === null) {
                    continue;
                }
                if (typeof entry === "object") {
                    try {
                        const str = JSON.stringify(entry);
                        if (!str) {
                            continue;
                        }
                        if (str.length > 150 || temp.length > 150) {
                            temp += (temp && temp.trim() !== "" ? " " : "") + JSON.stringify(entry, null, 4);
                        } else {
                            temp += (temp && temp.trim() !== "" ? " " : "") + str;
                        }
                    } catch (e) {
                        temp += (temp && temp.trim() !== "" ? " " : "") + "[object Object]";
                    }
                } else {
                    temp += (temp && temp.trim() !== "" ? " " : "") + String(entry);
                }
            }
        }
        this.currentLog += temp + "\n";
        return this;
    }

    /** Return only after persisting a resumable boundary during cooperative worker shutdown. */
    handoff() {
        return { __queue_handoff: true };
    }

    getLog() {
        return this.currentLog && this.currentLog.trim() !== "" ? this.currentLog : null;
    }

    wait(ms: number) {
        return new Promise((resolve) => {
            setTimeout(() => {
                resolve(true);
            }, ms);
        });
    }

    executeAgain(
        value: number = 30,
        unit:
            | "year"
            | "years"
            | "y"
            | "month"
            | "months"
            | "M"
            | "week"
            | "weeks"
            | "w"
            | "day"
            | "days"
            | "d"
            | "hour"
            | "hours"
            | "h"
            | "minute"
            | "minutes"
            | "m"
            | "second"
            | "seconds"
            | "s" = "seconds"
    ) {
        return { __execute_again: moment().add(value, unit).toDate() };
    }
}
