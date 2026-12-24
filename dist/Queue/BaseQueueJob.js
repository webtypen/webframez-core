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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BaseQueueJob = void 0;
const QueueDispatch_1 = require("./QueueDispatch");
const QueuePolicy_1 = require("./QueuePolicy");
const QueueExecutionContext_1 = require("./QueueExecutionContext");
const DBConnection_1 = require("../Database/DBConnection");
const NotificationService_1 = require("../Notifications/NotificationService");
const QueueJobNotification_1 = require("./QueueJobNotification");
const moment_1 = __importDefault(require("moment"));
const QueueJob_1 = require("./QueueJob");
class BaseQueueJob {
    constructor() {
        /** @deprecated Previously unused. Configure static retry or queue.jobs instead. */
        this.attempts = 3;
        this.currentLog = "";
    }
    handle(job) {
        return __awaiter(this, void 0, void 0, function* () { });
    }
    retryPolicy(job) {
        return __awaiter(this, void 0, void 0, function* () {
            return undefined;
        });
    }
    /** Called once on terminal budget exhaustion. Return "finished" if reconciliation resolved the job. */
    onRetryExhausted(job, error) {
        return __awaiter(this, void 0, void 0, function* () { });
    }
    static create(props) {
        return __awaiter(this, void 0, void 0, function* () {
            const last = yield QueueJob_1.QueueJob.where("number", "=", { $gte: 0 }).orderBy("number", "DESC").first();
            const job = new QueueJob_1.QueueJob();
            job.number = last && last.number ? last.number + 1 : 1;
            job.jobclass = this.name;
            job.status = "pending";
            job.created_at = new Date();
            if (props) {
                for (let key in props) {
                    job[key] = props[key];
                }
            }
            const rule = (0, QueuePolicy_1.queueOptions)(this.name).deduplication;
            if (rule && job.status === "pending" && !job._id && !job.notification_queue_job) {
                const jobs = (yield DBConnection_1.DBConnection.getDocumentStore()).collection("queue_jobs");
                const row = yield (0, QueueDispatch_1.dispatchGrouped)(jobs, Object.assign(Object.assign({}, props), { jobclass: this.name, number: job.number, status: job.status, created_at: job.created_at, _id: yield DBConnection_1.DBConnection.objectId(), execution_context: QueueExecutionContext_1.QueueExecutionContext.capture() }), rule);
                return DBConnection_1.DBConnection.mapDataToModel(QueueJob_1.QueueJob, row);
            }
            yield job.save();
            return job;
        });
    }
    static createWithNotification(props, options) {
        return __awaiter(this, void 0, void 0, function* () {
            const queue_job = QueueJobNotification_1.QueueJobNotification.merge(this.notification || {}, options);
            const job = yield this.create(Object.assign(Object.assign({}, props), { status: "initializing", notification_queue_job: true, notification_key: QueueJobNotification_1.QueueJobNotification.key }));
            let entry;
            try {
                // Operational inbox updates must not trigger outbound mail or push channels.
                entry = yield NotificationService_1.NotificationService.create(QueueJobNotification_1.QueueJobNotification.key, {}, Object.assign(Object.assign({}, options), { baseData: Object.assign(Object.assign({}, options.baseData), { _queue_job: job._id, queue_job, output_channels_finished_at: new Date() }) }));
                if (!entry)
                    throw new Error("Missing queue-job notification.");
                job._notification = entry._id;
                job.status = "pending";
                yield job.save();
                return job;
            }
            catch (error) {
                job.status = "failed";
                job.ended_at = new Date();
                yield job.save();
                if (entry)
                    yield NotificationService_1.NotificationService.setChangingStatus(entry, "error");
                throw error;
            }
        });
    }
    setNotification(job, patch) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!job.notification)
                throw new Error("Use createWithNotification to report progress.");
            yield NotificationService_1.NotificationService.updateQueueJob(job.notification, patch);
        });
    }
    setProgress(job, current, total, patch = {}) {
        return __awaiter(this, void 0, void 0, function* () {
            yield this.setNotification(job, Object.assign(Object.assign({}, patch), { progress: { current, total } }));
        });
    }
    incrementProgress(job, amount = 1, patch = {}) {
        var _a, _b;
        return __awaiter(this, void 0, void 0, function* () {
            const progress = (_b = (_a = job.notification) === null || _a === void 0 ? void 0 : _a.queue_job) === null || _b === void 0 ? void 0 : _b.progress;
            if (!progress)
                throw new Error("Initialize progress with a total before incrementing.");
            yield this.setProgress(job, progress.current + amount, progress.total, patch);
        });
    }
    log(...args) {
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
                        }
                        else {
                            temp += (temp && temp.trim() !== "" ? " " : "") + str;
                        }
                    }
                    catch (e) {
                        temp += (temp && temp.trim() !== "" ? " " : "") + "[object Object]";
                    }
                }
                else {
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
    wait(ms) {
        return new Promise((resolve) => {
            setTimeout(() => {
                resolve(true);
            }, ms);
        });
    }
    executeAgain(value = 30, unit = "seconds") {
        return { __execute_again: (0, moment_1.default)().add(value, unit).toDate() };
    }
}
exports.BaseQueueJob = BaseQueueJob;
