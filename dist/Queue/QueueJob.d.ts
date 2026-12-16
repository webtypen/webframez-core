import type { DatabaseId } from "../Database/DatabaseAdapter";
import { Model } from "../Database/Model";
import type { Notification } from "../Notifications/Notification";
export declare class QueueJob extends Model {
    notification_queue_job?: boolean;
    notification_key?: string;
    _notification?: DatabaseId;
    notification?: Notification;
    __table: string;
    save(): Promise<any>;
}
