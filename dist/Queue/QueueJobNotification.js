"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.QueueJobNotification = void 0;
const NotificationService_1 = require("../Notifications/NotificationService");
/** Only this presentation data is shared with the inbox. The job payload, log and exceptions stay private. */
class QueueJobNotification {
    static definition(targets) {
        return {
            key: this.key, targets, mode: "changing",
            getTitle: (entry) => __awaiter(this, void 0, void 0, function* () { var _a, _b; return (_b = (_a = entry.queue_job) === null || _a === void 0 ? void 0 : _a.title) !== null && _b !== void 0 ? _b : null; }),
            getDescription: (entry) => __awaiter(this, void 0, void 0, function* () { var _c, _d; return (_d = (_c = entry.queue_job) === null || _c === void 0 ? void 0 : _c.description) !== null && _d !== void 0 ? _d : null; }),
        };
    }
    static merge(previous, patch) {
        var _a, _b, _c, _d;
        const title = (_b = ((_a = patch.title) !== null && _a !== void 0 ? _a : previous.title)) === null || _b === void 0 ? void 0 : _b.trim();
        if (!title)
            throw new Error("Queue notification requires a title.");
        const progress = (_c = patch.progress) !== null && _c !== void 0 ? _c : previous.progress;
        if (progress && (!Number.isSafeInteger(progress.current) || !Number.isSafeInteger(progress.total)
            || progress.total < 1 || progress.current < 0 || progress.current > progress.total)) {
            throw new RangeError("Invalid queue notification progress.");
        }
        const detail = patch.detail || previous.detail ? Object.assign(Object.assign({}, previous.detail), patch.detail) : undefined;
        return { title, description: (_d = patch.description) !== null && _d !== void 0 ? _d : previous.description, detail, progress };
    }
    static start(job) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!job._notification)
                throw new Error("Notification queue-job has no notification reference.");
            const entry = yield NotificationService_1.NotificationService.getNotification(job._notification);
            if (entry._queue_job && String(entry._queue_job) !== String(job._id)) {
                throw new Error("Notification belongs to another job.");
            }
            const context = yield NotificationService_1.NotificationService.resolveTarget({ target: entry.target, target_id: entry.target_id });
            if (!(context === null || context === void 0 ? void 0 : context.targetModel))
                throw new Error("Notification queue-job references a missing target.");
            NotificationService_1.NotificationService.attachTargetModel(entry, context.targetModel);
            job.notification = entry;
            yield NotificationService_1.NotificationService.setChangingStatus(entry, "running");
            return entry;
        });
    }
}
exports.QueueJobNotification = QueueJobNotification;
QueueJobNotification.key = "queue.job";
QueueJobNotification.failure = "Der Auftrag konnte nicht abgeschlossen werden.";
