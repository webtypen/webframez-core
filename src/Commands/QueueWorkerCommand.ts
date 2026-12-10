import { QueueExecutionContext } from "../Queue/QueueExecutionContext";
import fs from "fs";
import { QueueHandoff } from "../Queue/QueueHandoff";
import { QueueWorkerCapacity } from "../Queue/QueueWorkerCapacity";
import crypto from "crypto";
import path from "path";
import moment from "moment-timezone";
import { ConsoleCommand } from "./ConsoleCommand";
import { QueueJobsRegisty } from "../Queue/QueueJobsRegisty";
import { storageDir } from "../Functions/FileFunctions";
import { StringFunctions } from "../Functions/StringFunctions";
import { Config } from "../Config";
import { DBConnection } from "../Database/DBConnection";
import { ErrorHandler } from "../ErrorHandling/ErrorHandler";
import { BackupManager } from "../Backup/BackupManager";
import { WebframezHooks } from "../Hooks/WebframezHooks";
import { getDueAutomationExecutions } from "../Queue/AutomationSchedule";
import { Notification } from "../Notifications/Notification";
import { NotificationService } from "../Notifications/NotificationService";
import { QueueRetryLimitError } from "../Queue/QueueRetryLimitError";
import { QueueRetryPolicy, QueueRetryOptions } from "../Queue/QueueRetryPolicy";

export class QueueWorkerCommand extends ConsoleCommand {
    // Command
    static signature = "queue:worker";
    static description = "Runs a specific queue worker";

    // State
    workerKey: string | null = null;
    workerConfig: any = null;
    startTime: any = null;
    currentJob: any = null;
    jobTypes: any = {};
    autorestart = false;
    workerOperationId: string | null = null;
    workerHadError = false;
    lastAutomationCheckAt: any = null;

    private stopping = false;
    private readonly drain = new AbortController();
    private readonly generation = crypto.randomUUID();
    private readonly activeJobs = new Map<string, { id: string; number: number }>();
    private automationRun: Promise<void> | null = null;
    private runtimeState: Record<string, any> = {};
    private wakeWaiters = new Set<() => void>();
    private readonly stopSignal = () => this.requestStop();

    get workerInstanceKey() {
        const instance = process.env.WEBFRAMEZ_QUEUE_INSTANCE;
        if (instance && !/^[A-Za-z0-9_.-]+$/.test(instance)) throw new Error("Invalid queue instance ID");
        return this.workerKey + (instance ? `--${instance}` : "");
    }

    requestStop() {
        this.stopping = true;
        this.drain.abort();
        try {
            this.updateWorkerStatus({ status: "draining", status_at: new Date().toISOString() });
        } catch (error) {
            // A telemetry/storage failure must not turn a graceful signal into a job interruption.
            console.error("Could not publish queue drain status", error);
        }
        for (const wake of this.wakeWaiters) wake();
    }

    private publishRuntimeState(values: Record<string, any>) {
        this.runtimeState = { ...this.runtimeState, ...values, pid: process.pid, worker: this.workerKey,
            protocol: "queue.handoff.v1", concurrency: this.workerConfig?.concurrency ?? 1, handoffs_completed: this.jobsHandedOff };
        const target = process.env.WEBFRAMEZ_QUEUE_STATE_FILE;
        if (!target) return;
        const temporary = `${target}.${process.pid}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify(this.runtimeState), { mode: 0o600 });
        fs.renameSync(temporary, target);
    }

    // Statistics
    jobsExecuted = 0;
    jobsSucceeded = 0;
    jobsFailed = 0;
    jobsHandedOff = 0;
    lastJob: any = null;

    log(message: string) {
        this.writeln(
            `[${this.workerKey} | ${moment()
                .tz(this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin")
                .format("YY-MM-DD HH:mm:ss")}] ${message}`
        );
    }

    private formatAutomationCommand(automation: any) {
        if (automation.jobclass === "BackupRunJob" && automation.payload && automation.payload.backupKey) {
            return `backup:run ${automation.payload.backupKey}`;
        }

        return automation.jobclass || "unknown";
    }

    private formatAutomationExecution(execution: any) {
        if (!Array.isArray(execution)) {
            return "invalid execution";
        }

        const [type, value, rawOptions, rawExtraOptions] = execution;
        const options = type === "monthly" && typeof rawOptions === "string" ? rawExtraOptions : rawOptions;
        const suffix = options && options.identifier ? ` (${options.identifier})` : "";

        if (type === "daily") {
            return `daily at ${value}${suffix}`;
        }

        if (type === "every_hour") {
            return `every hour at minute ${value !== undefined && value !== null ? value : 0}${suffix}`;
        }

        if (type === "every_x_mins") {
            return `every ${value} minute(s)${suffix}`;
        }

        if (type === "every_x_secs") {
            return `every ${value} second(s)${suffix}`;
        }

        if (type === "monthly") {
            return `monthly on day ${value} at ${rawOptions}${suffix}`;
        }

        if (value !== undefined && value !== null) {
            return `${type} at ${value}${suffix}`;
        }

        return `${type}${suffix}`;
    }

    private logRegisteredAutomation() {
        const automations = this.getWorkerAutomation();
        if (!automations || automations.length < 1) {
            this.log("Registered automations: none");
            return;
        }

        this.log("Registered automations:");
        for (const automation of automations) {
            const command = this.formatAutomationCommand(automation);
            const executions =
                automation.executions && Array.isArray(automation.executions) && automation.executions.length > 0
                    ? automation.executions.map((execution: any) => this.formatAutomationExecution(execution)).join(", ")
                    : "no executions";
            this.log(`- ${command}: ${executions}`);
        }
    }

    async handle() {
        const workerKey = this.getOption("worker");
        if (!workerKey || typeof workerKey !== "string" || workerKey.trim() === "") {
            this.error("You must specify a worker key using --worker=<worker_key>");
            this.workerHadError = true;
            return;
        }

        this.workerConfig = Config.get("queue.workers." + workerKey);
        if (!this.workerConfig) {
            this.error(`Worker '${workerKey}' is not defined in the queue configuration.`);
            this.workerHadError = true;
            return;
        }

        if (!this.workerConfig.is_active) {
            this.error(`Worker '${workerKey}' is disabled in the queue configuration.`);
            this.workerHadError = true;
            return;
        }

        QueueWorkerCapacity.validate(this.workerConfig);
        this.workerKey = workerKey;
        this.startTime = moment().tz(this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin");
        if (!this.init()) {
            this.workerHadError = true;
            return;
        }

        process.on("SIGTERM", this.stopSignal);
        process.on("SIGINT", this.stopSignal);
        this.workerOperationId = WebframezHooks.createOperationId("worker");
        try {
            await WebframezHooks.emit("queue.worker.start", {
                operationId: this.workerOperationId,
                name: workerKey,
                attributes: {
                    "webframez.queue.worker": workerKey,
                },
            });

            this.log("Queue started");
            this.logRegisteredAutomation();
            await this.run();
        } catch (e) {
            this.workerHadError = true;
            if (this.workerOperationId) {
                await WebframezHooks.emit("queue.worker.error", {
                    operationId: this.workerOperationId,
                    name: workerKey,
                    status: "error",
                    error: e,
                    attributes: {
                        "webframez.queue.worker": workerKey,
                    },
                });
            }
            await ErrorHandler.report(e, {
                scope: "command",
                source: "queue.worker.run",
                command: {
                    signature: (this.constructor as any).signature,
                    className: this.constructor.name,
                    args: this.args,
                },
                metadata: {
                    worker: this.workerKey,
                },
            });
            this.error(`Queue run failed: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            this.stopping = true;
            for (const wake of this.wakeWaiters) wake();
            await this.automationRun;
            try {
                if (!this.workerHadError && this.workerOperationId) {
                    await WebframezHooks.emit("queue.worker.end", {
                        operationId: this.workerOperationId,
                        name: workerKey,
                        status: "ok",
                        attributes: {
                            "webframez.queue.worker": workerKey,
                        },
                    });
                }
                this.log("Queue stopped");
                this.updateWorkerStatus({
                    status: "stopped",
                    ended_at: new Date().toISOString(),
                    current_job: null,
                    current_job_number: null,
                });
            } finally {
                process.off("SIGTERM", this.stopSignal);
                process.off("SIGINT", this.stopSignal);
            }
        }
    }

    init() {
        // Register Job-Types
        for (let entry of QueueJobsRegisty.getJobs()) {
            this.jobTypes[entry.name] = entry;
        }

        if (!this.canStart()) {
            return false;
        }

        if (!fs.existsSync(storageDir("queue"))) {
            fs.mkdirSync(storageDir("queue"), { recursive: true });
        }

        const filePath = storageDir("queue", `worker_${this.workerInstanceKey}.json`);
        let lastLogFile: any = null;
        if (fs.existsSync(filePath)) {
            try {
                const json = JSON.parse(fs.readFileSync(filePath, "utf-8"));
                if (json && typeof json === "object") {
                    lastLogFile = json;
                }
            } catch (e) {
                console.error(e);
            }
        }

        fs.writeFileSync(
            filePath,
            JSON.stringify({
                worker: this.workerKey,
                config: this.workerConfig,
                pid: process.pid,
                started_at: new Date(),
                status: "waiting",
                ...(lastLogFile && lastLogFile.log_file ? { log_file: lastLogFile.log_file } : {}),
                ...(lastLogFile && lastLogFile.autorestart ? { autorestart: true } : {}),
            }),
            "utf-8"
        );

        if (lastLogFile && lastLogFile.autorestart) {
            this.autorestart = true;
        }
        return true;
    }

    canStart() {
        const filePath = storageDir("queue", `worker_${this.workerInstanceKey}.json`);
        if (!fs.existsSync(filePath)) {
            return true;
        }

        let file: any = null;
        try {
            file = JSON.parse(fs.readFileSync(filePath, "utf-8"));
        } catch (e) {
            return true;
        }

        if (!file || !file.pid || parseInt(file.pid) < 1 || parseInt(file.pid) === process.pid) {
            return true;
        }

        const isRunning = (() => {
            try {
                // Signal 0 does not kill the process, just checks if it exists
                process.kill(parseInt(file.pid), 0);
                return true;
            } catch (e) {
                return false;
            }
        })();

        if (isRunning) {
            this.error(`Worker '${this.workerKey}' is already running (PID: ${file.pid} | Current-PID: ${process.pid}).`);
            return false;
        }
        return true;
    }

    random(min: number, max: number) {
        return Math.floor(Math.random() * (max - min + 1)) + min;
    }

    async wait(ms: number) {
        if (this.stopping) return;
        await new Promise<void>((resolve) => {
            const done = () => {
                clearTimeout(timer);
                this.wakeWaiters.delete(done);
                resolve();
            };
            const timer = setTimeout(done, ms);
            this.wakeWaiters.add(done);
        });
    }

    async waitRun() {
        return new Promise(async (resolve) => {
            this.updateWorkerStatus({
                status: "waiting",
                status_at: new Date().toISOString(),
                current_job: null,
                current_job_number: null,
            });

            await this.wait(1000);
            resolve(true);
        });
    }

    async cancelRun(jobId: any) {
        return new Promise(async (resolve) => {
            const connection = await DBConnection.getConnection();
            await DBConnection.documentStore(connection)
                .collection("queue_jobs")
                .updateOne(
                    {
                        _id: jobId,
                    },
                    {
                        $set: { status: "canceled" },
                    }
                );

            await this.waitRun();
            resolve(true);
        });
    }

    updateWorkerStatus(values: { [key: string]: any }) {
        const jobs = [...this.activeJobs.values()];
        values = { ...values, active_jobs: jobs, active_count: jobs.length,
            current_job: jobs[0]?.id ?? null, current_job_number: jobs[0]?.number ?? null };
        if (jobs.length && values.status === "waiting") values.status = "running";
        if (this.stopping && values.status !== "stopped") values = { ...values, status: "draining" };
        this.publishRuntimeState(values);
        const filePath = storageDir("queue", `worker_${this.workerInstanceKey}.json`);
        if (!fs.existsSync(filePath)) return;

        const json = JSON.parse(fs.readFileSync(filePath, "utf-8"));
        for (const key in values) {
            json[key] = values[key];
        }
        fs.writeFileSync(filePath, JSON.stringify(json), "utf-8");
    }

    getWorkerAutomation() {
        const out: any[] = [];
        if (this.workerConfig && this.workerConfig.automation && Array.isArray(this.workerConfig.automation)) {
            out.push(...this.workerConfig.automation);
        }

        if (Config.get("backup")) {
            try {
                out.push(...new BackupManager().getAutomationEntries(this.workerKey || undefined));
            } catch (e) {
                this.log(`Backup automation config failed: ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        return out;
    }

    getWorkerJobclasses() {
        if (!this.workerConfig || !this.workerConfig.jobclasses || this.workerConfig.jobclasses.length < 1) {
            return null;
        }

        const jobclasses = [...this.workerConfig.jobclasses];
        if (this.workerConfig.includeBackupJobs !== false && Config.get("backup") && !jobclasses.includes("BackupRunJob")) {
            jobclasses.push("BackupRunJob");
        }
        return jobclasses;
    }

    private getWorkerTimezone() {
        return this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin";
    }

    private getAutomationExecutionPayload(automation: any, options: any) {
        return automation.payload || (options && options.payload)
            ? {
                  ...(automation.payload ? automation.payload : {}),
                  ...(options && options.payload ? options.payload : {}),
              }
            : null;
    }

    private createAutomationEntry(
        automation: any,
        type: any,
        value: any,
        options: any,
        executionIdentifier: string | null,
        executionKey: string,
        dueAt: any
    ) {
        return {
            ...automation,
            _execution: {
                key: `${automation.jobclass}_${executionKey}${executionIdentifier ? "_" + executionIdentifier : ""}_${type === "every_x_secs" ? dueAt.valueOf() : dueAt.format("YYYY-MM-DD_HH:mm")}`,
                type: type,
                value: value,
                identifier: executionIdentifier,
                scheduled_at: dueAt.toDate(),
                payload: this.getAutomationExecutionPayload(automation, options),
            },
        };
    }

    checkWorkerAutomation(since?: any, until?: any) {
        const workerAutomation = this.getWorkerAutomation();
        if (!workerAutomation || workerAutomation.length < 1) {
            return null;
        }

        const out: any = [];
        const timezone = this.getWorkerTimezone();
        const now = until ? until.clone().tz(timezone) : moment().tz(timezone);
        const checkedSince = since ? since.clone().tz(timezone) : now.clone().startOf("minute").subtract(1, "millisecond");
        let automationIndex = -1;
        for (let automation of workerAutomation) {
            automationIndex++;
            if (!automation.jobclass || !this.jobTypes[automation.jobclass]) {
                this.log(`Invalid job class '${automation.jobclass}' in worker automation.`);
                this.error(`Invalid job class '${automation.jobclass}' in worker automation.`);
                continue;
            }

            if (!automation.executions || !Array.isArray(automation.executions) || automation.executions.length === 0) {
                continue;
            }

            for (const execution of getDueAutomationExecutions(
                automation.executions,
                checkedSince,
                now,
                timezone,
                automation.identifier || null
            )) {
                out.push(
                    this.createAutomationEntry(
                        automation,
                        execution.type,
                        execution.value,
                        execution.options,
                        execution.identifier,
                        execution.executionKey,
                        execution.dueAt
                    )
                );
            }
        }
        return out;
    }

    async runAutomation() {
        if (this.getWorkerAutomation().length < 1) {
            return;
        }

        try {
            let automationChecking = true;
            const connection = await DBConnection.getConnection();
            while (automationChecking) {
                if (this.checkStop()) {
                    automationChecking = false;
                    break;
                }

                const now = moment().tz(this.getWorkerTimezone());
                const checkedSince = this.lastAutomationCheckAt
                    ? this.lastAutomationCheckAt.clone()
                    : now.clone().startOf("minute").subtract(1, "millisecond");
                this.lastAutomationCheckAt = now.clone();
                const checkAutomation = this.checkWorkerAutomation(checkedSince, now);
                if (!checkAutomation || checkAutomation.length < 1) {
                    await this.wait(5000);
                    continue;
                }

                for (let automation of checkAutomation) {
                    if (this.checkStop()) break;
                    if (!automation || !automation.jobclass || !automation._execution || !automation._execution.key) {
                        continue;
                    }

                    const existingJob = await DBConnection.documentStore(connection).collection("queue_jobs").findOne({
                        is_automated: true,
                        automation_key: automation._execution.key,
                    });
                    if (existingJob) {
                        continue;
                    }

                    // Create the automation job
                    const now = moment().tz(this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin");
                    const newJob = {
                        _id: await DBConnection.objectId(crypto.createHash("sha256").update("queue-automation:" + automation._execution.key).digest("hex").slice(0, 24)),
                        jobclass: automation.jobclass,
                        number: await this.getNextJobNumber(connection),
                        is_automated: true,
                        automation_key: automation._execution.key,
                        automation_execution: automation._execution,
                        payload: automation._execution.payload || null,
                        status: "pending",
                        priority: automation.priority || 0,
                        data: automation.data || {},
                        created_at: now.toDate(),
                        started_at: null,
                        ended_at: null,
                        executions: [],
                        worker: this.workerKey,
                    };
                    if (this.checkStop()) break;
                    try {
                        await DBConnection.documentStore(connection).collection("queue_jobs").insertOne(newJob);
                    } catch (error) {
                        // Concurrent replicas may schedule the same occurrence; the primary key arbitrates.
                        const existing = await DBConnection.documentStore(connection).collection("queue_jobs").findOne({ _id: newJob._id });
                        if (!existing) throw error;
                    }
                }

                await this.wait(5000);
            }
        } catch (e) {
            await ErrorHandler.report(e, {
                scope: "command",
                source: "queue.worker.automation",
                command: {
                    signature: (this.constructor as any).signature,
                    className: this.constructor.name,
                    args: this.args,
                },
                metadata: {
                    worker: this.workerKey,
                },
            });
        }
    }

    async getNextJobNumber(connection: any): Promise<number> {
        const lastJob = await DBConnection.documentStore(connection)
            .collection("queue_jobs")
            .findOne({}, { sort: { number: -1 } });

        return lastJob ? (lastJob.number || 0) + 1 : 1;
    }

    checkStop() {
        if (this.stopping) return true;
        if (!this.workerKey) return false;

        const stopFilePath = path.join(storageDir(), "queue", this.workerInstanceKey + ".stop");
        if (fs.existsSync(stopFilePath)) {
            if (this.autorestart) {
                fs.writeFileSync(
                    path.join(storageDir(), "queue", this.workerKey + ".stop-autorestart"),
                    JSON.stringify({ date: new Date() })
                );
            }
            this.requestStop();
            return true;
        }
        return false;
    }

    async run() {
        const connection = await DBConnection.getConnection();

        this.updateWorkerStatus({ status: "waiting", current_job: null });
        QueueWorkerCapacity.validate(this.workerConfig);
        this.automationRun = this.runAutomation();
        const monitor = setInterval(() => this.checkStop(), 1000);
        try {
            const slots = Array.from({ length: this.workerConfig.concurrency ?? 1 }, () =>
                QueueExecutionContext.withDrainSignal(this.drain.signal, () => this.runSlot(connection))
                    .catch(error => { this.requestStop(); throw error; }));
            // Never exit while another slot is still persisting its outcome.
            const results = await Promise.allSettled(slots);
            const failed = results.find(result => result.status === "rejected") as PromiseRejectedResult | undefined;
            if (failed) throw failed.reason;
        } finally {
            clearInterval(monitor);
        }
    }

    private async runSlot(connection: any) {
        while (true) {
            const now = moment().tz(this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin");

            if (this.checkStop()) {
                this.log(`Worker ${this.workerKey} received stop signal.`);
                break;
            }

            if (!QueueWorkerCapacity.available(this.workerConfig)) {
                await this.wait(1000);
                continue;
            }

            const executionKey =
                moment()
                    .tz(this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin")
                    .format("YYYYMMDDHHmmss") + StringFunctions.random(24);
            const workerJobclasses = this.getWorkerJobclasses();
            const jobUpdate = await DBConnection.documentStore(connection)
                .collection("queue_jobs")
                .findOneAndUpdate(
                    {
                        status: "pending",
                        jobclass: workerJobclasses && workerJobclasses.length > 0 ? { $in: workerJobclasses } : { $ne: null },
                        worker: { $in: [null, this.workerKey] },
                        $or: [
                            {
                                not_before: null,
                            },
                            {
                                not_before: { $lte: now.toDate() },
                            },
                        ],
                    },
                    {
                        $set: {
                            status: "running",
                            started_at: now.toDate(),
                            worker: this.workerKey,
                        },
                    },
                    {
                        sort: { priority: -1, created_at: 1 },
                        returnDocument: "after",
                    }
                );

            const job = jobUpdate;

            // A signal can arrive while the atomic claim is in flight. Return that claim before executing it.
            if (this.checkStop()) {
                if (job?._id) await DBConnection.documentStore(connection).collection("queue_jobs").updateOne(
                    { _id: job._id, status: "running", worker: this.workerKey },
                    { $set: { status: "pending", started_at: null } }
                );
                break;
            }

            if (!job || !job.jobclass || !job._id) {
                this.currentJob = null;

                if (job && job._id) {
                    await this.cancelRun(job._id);
                } else {
                    await this.waitRun();
                }
                continue;
            }

            this.activeJobs.set(String(job._id), { id: String(job._id), number: job.number });
            try {
                this.log(
                    `Start Job #${job.number} - ${job.jobclass}` +
                        (job.automation_execution
                            ? ` (${job.automation_execution.type}: ${job.automation_execution.value}${
                                  job.automation_execution.identifier ? " - " + job.automation_execution.identifier : ""
                              })`
                            : "")
                );
                const startedAt = new Date();
                this.updateWorkerStatus({
                    status: "running",
                    status_at: new Date().toISOString(),
                    current_job: job._id.toString(),
                    current_job_number: job.number,
                });

                const owner = { worker: this.workerKey!, instance: this.workerInstanceKey, pid: process.pid, generation: this.generation };
                job.handoffs = QueueHandoff.resume(job.handoffs, owner, startedAt);
                const previousAttempts = QueueRetryPolicy.attempts(job);
                const previousFailures = QueueRetryPolicy.failures(job);
                job.first_started_at = QueueRetryPolicy.startedAt(job, startedAt);
                job.attempts_made = previousAttempts + 1;
                job.failed_attempts = previousFailures;
                job.executions = [
                    { key: executionKey, worker: this.workerKey, owner, status: "running", started_at: startedAt },
                    ...(job.executions && job.executions.length > 0 ? job.executions : []),
                ];

                await DBConnection.documentStore(connection)
                    .collection("queue_jobs")
                    .updateOne(
                        { _id: job._id },
                        {
                            $set: {
                                started_at: startedAt,
                                ended_at: null,
                                first_started_at: job.first_started_at,
                                attempts_made: job.attempts_made,
                                failed_attempts: job.failed_attempts,
                                executions: job.executions,
                                handoffs: job.handoffs,
                            },
                        }
                    );

                this.currentJob = {
                    _id: job._id.toString(),
                    execution_key: executionKey,
                    started_at: startedAt,
                    job_executions_count: job.executions.length,
                };

                let retryPolicy: QueueRetryOptions | null = null;
                let jobInstance: any = null;
                let jobNotification: Notification | null = null;
                const jobType: any = this.jobTypes && this.jobTypes[job.jobclass] ? this.jobTypes[job.jobclass] : null;
                const jobOperationId = WebframezHooks.createOperationId("job");
                await ErrorHandler.withContext({ scope: "job", operationId: jobOperationId, job: { id: String(job._id), number: job.number, jobclass: job.jobclass, worker: this.workerKey, instance: process.env.WEBFRAMEZ_QUEUE_INSTANCE, attempt: job.attempts_made } }, async () => {
                    await WebframezHooks.emit("queue.job.start", {
                        operationId: jobOperationId,
                        parentOperationId: this.workerOperationId,
                        name: job.jobclass,
                        attributes: {
                            "webframez.queue.job": job.jobclass,
                            "webframez.queue.worker": this.workerKey,
                        },
                    });

                    try {
                        jobInstance = jobType ? new jobType() : null;
                        retryPolicy = QueueRetryPolicy.resolve(job.jobclass, jobType, await jobInstance?.retryPolicy?.(job));
                        if (job.retry_exhaustion_attempts) throw new QueueRetryLimitError("Retry exhaustion finalization pending.");
                        QueueRetryPolicy.assertCanRun(retryPolicy, job, previousAttempts, startedAt);

                        if (job.notification_queue_job) {
                            if (!job._notification) {
                                throw new Error(`Notification queue-job '${job._id.toString()}' has no _notification reference.`);
                            }
                            jobNotification = await NotificationService.getNotification(job._notification);
                            const targetContext = await NotificationService.resolveTarget({
                                target: jobNotification.target as string,
                                target_id: jobNotification.target_id as any,
                            });
                            if (!targetContext?.targetModel) {
                                throw new Error(
                                    `Notification queue-job '${job._id.toString()}' references a missing target.`,
                                );
                            }
                            NotificationService.attachTargetModel(jobNotification, targetContext.targetModel);
                            job.notification = jobNotification;
                            await NotificationService.setChangingStatus(jobNotification, "running");
                        }

                        if (!jobType) {
                            throw new Error(`QueueError: Invalid job-type ${job.jobclass}`);
                        }

                        const result: any = await ErrorHandler.withContext({ scope: "job", operationId: jobOperationId, job: { id: String(job._id), number: job.number, jobclass: job.jobclass, worker: this.workerKey, instance: process.env.WEBFRAMEZ_QUEUE_INSTANCE, attempt: job.attempts_made } }, () => QueueExecutionContext.run(job.execution_context, () => jobInstance.handle(job)));

                        const endedAt = new Date();
                        job.status = "finished";
                        job.ended_at = endedAt;
                        job.executions[0].status = "finished";
                        job.executions[0].ended_at = endedAt;
                        job.executions[0].log = jobInstance.getLog();
                        job.executions[0].duration_ms = moment().diff(moment(startedAt), "milliseconds");

                        if (result?.__queue_handoff) {
                            if (!this.drain.signal.aborted) throw new Error("Queue handoff requires a draining worker.");
                            job.status = "pending";
                            job.ended_at = null;
                            job.not_before = endedAt;
                            job.attempts_made = previousAttempts;
                            job.executions[0].status = "handed_off";
                            job.handoffs = QueueHandoff.release(job.handoffs, owner, endedAt);
                        } else if (result && typeof result === "object" && result.__execute_again) {
                            job.status = "pending";
                            job.ended_at = null;
                            job.not_before = QueueRetryPolicy.rescheduleAt(retryPolicy, job, job.attempts_made, result.__execute_again, endedAt);
                        }

                        if (jobNotification) {
                            await NotificationService.setChangingStatus(
                                jobNotification,
                                job.status === "pending" ? "pending" : "success",
                            );
                        }

                        await DBConnection.documentStore(connection)
                            .collection("queue_jobs")
                            .updateOne(
                                { _id: job._id },
                                {
                                    $set: {
                                        status: job.status,
                                        ended_at: job.ended_at,
                                        not_before: job.status === "pending" ? job.not_before : null,
                                        executions: [...job.executions],
                                        attempts_made: job.attempts_made,
                                        handoffs: job.handoffs,
                                        handoff_count: job.handoffs.length,
                                    },
                                }
                            );

                        this.jobsSucceeded++;
                        if (result?.__queue_handoff) this.jobsHandedOff++;
                        await WebframezHooks.emit("queue.job.end", {
                            operationId: jobOperationId,
                            parentOperationId: this.workerOperationId,
                            name: job.jobclass,
                            status: "ok",
                            attributes: {
                                "webframez.queue.job": job.jobclass,
                                "webframez.queue.worker": this.workerKey,
                                "webframez.queue.job.status": job.status,
                            },
                        });
                        this.log(`Finished Job #${job.number} - ${job.jobclass} - ${(job.executions[0].duration_ms / 1000).toFixed(2)}s`);
                    } catch (e) {
                        await WebframezHooks.emit("queue.job.error", {
                            operationId: jobOperationId,
                            parentOperationId: this.workerOperationId,
                            name: job.jobclass,
                            status: "error",
                            error: e,
                            attributes: {
                                "webframez.queue.job": job.jobclass,
                                "webframez.queue.worker": this.workerKey,
                            },
                        });
                        const errorMessage = e instanceof Error ? e.stack || e.message : String(e);
                        const endedAt = new Date();
                        job.failed_attempts = previousFailures + 1;
                        let retryAt = retryPolicy
                            ? QueueRetryPolicy.retryAt(retryPolicy, job, job.attempts_made, job.failed_attempts, e, endedAt)
                            : null;

                        let recovered = false;
                        const exhausted = retryPolicy && (e instanceof QueueRetryLimitError
                            || retryPolicy.retryOn !== "never" && (e as any)?.retryable !== false && (retryPolicy.retryOn === "all" || (e as any)?.retryable === true)
                                && !retryAt);
                        if (exhausted && jobInstance?.onRetryExhausted && (job.retry_exhaustion_attempts || 0) < retryPolicy!.maxFinalizationAttempts) {
                            job.retry_exhaustion_attempts = (job.retry_exhaustion_attempts || 0) + 1;
                            try {
                                recovered = await QueueExecutionContext.run(job.execution_context, () => jobInstance.onRetryExhausted(job, e as Error)) === "finished";
                                job.retry_exhaustion_error = null;
                            } catch (finalizationError) {
                                if ((finalizationError as any)?.retryable !== false && job.retry_exhaustion_attempts < retryPolicy!.maxFinalizationAttempts) {
                                    retryAt = new Date(endedAt.getTime() + retryPolicy!.delaySeconds * 1000);
                                }
                                job.retry_exhaustion_error = finalizationError instanceof Error ? finalizationError.message : "Queue exhaustion finalization failed.";
                                await ErrorHandler.report(finalizationError, { scope: "job", source: "queue.retry.exhausted", job: { number: job.number, jobclass: job.jobclass } });
                            }
                        }

                        await ErrorHandler.report(e, {
                            scope: "job",
                            source: "queue.worker.job.handle",
                            job: {
                                id: job && job._id ? job._id.toString() : undefined,
                                number: job && job.number ? job.number : undefined,
                                jobclass: job && job.jobclass ? job.jobclass : undefined,
                                worker: this.workerKey,
                                instance: process.env.WEBFRAMEZ_QUEUE_INSTANCE,
                                attempt: job.attempts_made,
                                status: recovered ? "finished" : retryAt ? "pending" : "failed",
                                retryAt: retryAt?.toISOString() || null,
                            },
                            metadata: {
                                executionKey: executionKey,
                            },
                        });

                        let notificationFailureStatusSaved = false;
                        if (jobNotification) {
                            try {
                                await NotificationService.setChangingStatus(jobNotification, recovered ? "success" : retryAt ? "pending" : "error", recovered ? undefined : errorMessage);
                                notificationFailureStatusSaved = true;
                            } catch (notificationError) {
                                await ErrorHandler.report(notificationError, {
                                    scope: "job",
                                    source: "queue.worker.notification.status",
                                    job: {
                                        id: job && job._id ? job._id.toString() : undefined,
                                        number: job && job.number ? job.number : undefined,
                                        jobclass: job && job.jobclass ? job.jobclass : undefined,
                                        worker: this.workerKey,
                                    },
                                    metadata: {
                                        notification: job._notification ? job._notification.toString() : null,
                                    },
                                });
                            }
                        }

                        if (!recovered && !retryAt && !notificationFailureStatusSaved && job.notification_queue_job && job._notification) {
                            try {
                                const notificationFound = await NotificationService.setQueueJobFailureStatus(
                                    job._notification,
                                    errorMessage,
                                );
                                if (!notificationFound) {
                                    throw new Error(
                                        `Notification queue-job '${job._id.toString()}' references a missing notification '${job._notification.toString()}'.`,
                                    );
                                }
                            } catch (notificationError) {
                                await ErrorHandler.report(notificationError, {
                                    scope: "job",
                                    source: "queue.worker.notification.status.fallback",
                                    job: {
                                        id: job && job._id ? job._id.toString() : undefined,
                                        number: job && job.number ? job.number : undefined,
                                        jobclass: job && job.jobclass ? job.jobclass : undefined,
                                        worker: this.workerKey,
                                    },
                                    metadata: {
                                        notification: job._notification.toString(),
                                    },
                                });
                            }
                        }

                        job.status = recovered ? "finished" : retryAt ? "pending" : "failed";
                        job.ended_at = retryAt ? null : endedAt;
                        job.not_before = retryAt;
                        job.executions[0].status = "failed";
                        job.executions[0].ended_at = endedAt;
                        job.executions[0].error = errorMessage;
                        job.executions[0].duration_ms = moment().diff(moment(startedAt), "milliseconds");

                        if (jobInstance) {
                            job.executions[0].log = jobInstance.getLog();
                        }

                        await DBConnection.documentStore(connection)
                            .collection("queue_jobs")
                            .updateOne(
                                { _id: job._id },
                                {
                                    $set: {
                                        status: job.status,
                                        ended_at: job.ended_at,
                                        not_before: job.not_before,
                                        failed_attempts: job.failed_attempts,
                                        retry_exhaustion_error: job.retry_exhaustion_error || null,
                                        retry_exhaustion_attempts: job.retry_exhaustion_attempts || 0,
                                        executions: [...job.executions],
                                    },
                                }
                            );
                        this.jobsFailed++;
                        this.log(recovered ? `Reconciled Job #${job.number} - ${job.jobclass} at retry exhaustion` : retryAt
                            ? `Retry Job #${job.number} - ${job.jobclass} at ${retryAt.toISOString()} (attempt ${job.attempts_made}/${retryPolicy!.maxAttempts}, error ${job.failed_attempts}/${retryPolicy!.maxErrorRetries + 1})`
                            : `Failed Job #${job.number} - ${job.jobclass} - ${(job.executions[0].duration_ms / 1000).toFixed(2)}s`);
                    }

                });

                this.jobsExecuted++;
                this.currentJob = null;

                this.updateWorkerStatus({
                    status: "waiting",
                    last_job: job._id.toString(),
                });
            } finally {
                this.activeJobs.delete(String(job._id));
                this.updateWorkerStatus({ status: "waiting" });
            }
            await this.waitRun();
        }
    }
}
