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
exports.QueueWorkerCommand = void 0;
const CoreDeploymentProtocols_1 = require("../Deployment/CoreDeploymentProtocols");
const QueueAutomationGate_1 = require("../Queue/QueueAutomationGate");
const QueueDispatch_1 = require("../Queue/QueueDispatch");
const QueueMonitor_1 = require("../Queue/QueueMonitor");
const QueueManagedLease_1 = require("../Queue/QueueManagedLease");
const QueuePolicy_1 = require("../Queue/QueuePolicy");
const QueueIndexes_1 = require("../Queue/QueueIndexes");
const QueueTiming_1 = require("../Hooks/QueueTiming");
const QueueJobNotification_1 = require("../Queue/QueueJobNotification");
const QueueExecutionContext_1 = require("../Queue/QueueExecutionContext");
const fs_1 = __importDefault(require("fs"));
const QueueHandoff_1 = require("../Queue/QueueHandoff");
const QueuePressure_1 = require("../Hooks/QueuePressure");
const QueueWorkerCapacity_1 = require("../Queue/QueueWorkerCapacity");
const crypto_1 = __importDefault(require("crypto"));
const path_1 = __importDefault(require("path"));
const moment_timezone_1 = __importDefault(require("moment-timezone"));
const ConsoleCommand_1 = require("./ConsoleCommand");
const QueueJobsRegisty_1 = require("../Queue/QueueJobsRegisty");
const FileFunctions_1 = require("../Functions/FileFunctions");
const StringFunctions_1 = require("../Functions/StringFunctions");
const Config_1 = require("../Config");
const DBConnection_1 = require("../Database/DBConnection");
const ErrorHandler_1 = require("../ErrorHandling/ErrorHandler");
const BackupManager_1 = require("../Backup/BackupManager");
const WebframezHooks_1 = require("../Hooks/WebframezHooks");
const AutomationSchedule_1 = require("../Queue/AutomationSchedule");
const NotificationService_1 = require("../Notifications/NotificationService");
const QueueRetryLimitError_1 = require("../Queue/QueueRetryLimitError");
const QueueRetryPolicy_1 = require("../Queue/QueueRetryPolicy");
class QueueWorkerCommand extends ConsoleCommand_1.ConsoleCommand {
    constructor() {
        super(...arguments);
        // State
        this.workerKey = null;
        this.workerConfig = null;
        this.startTime = null;
        this.currentJob = null;
        this.jobTypes = {};
        this.autorestart = false;
        this.workerOperationId = null;
        this.workerHadError = false;
        this.lastAutomationCheckAt = null;
        this.stopping = false;
        this.drain = new AbortController();
        this.generation = crypto_1.default.randomUUID();
        this.activeJobs = new Map();
        this.automationGate = new QueueAutomationGate_1.QueueAutomationGate();
        this.automationRun = null;
        this.runtimeState = {};
        this.wakeWaiters = new Set();
        this.stopSignal = () => this.requestStop();
        // Statistics
        this.jobsExecuted = 0;
        this.jobsSucceeded = 0;
        this.jobsFailed = 0;
        this.jobsHandedOff = 0;
        this.lastJob = null;
    }
    get workerInstanceKey() {
        const instance = process.env.WEBFRAMEZ_QUEUE_INSTANCE;
        if (instance && !/^[A-Za-z0-9_.-]+$/.test(instance))
            throw new Error("Invalid queue instance ID");
        return this.workerKey + (instance ? `--${instance}` : "");
    }
    requestStop() {
        this.stopping = true;
        this.drain.abort();
        try {
            this.updateWorkerStatus({ status: "draining", status_at: new Date().toISOString() });
        }
        catch (error) {
            // A telemetry/storage failure must not turn a graceful signal into a job interruption.
            console.error("Could not publish queue drain status", error);
        }
        for (const wake of this.wakeWaiters)
            wake();
    }
    publishRuntimeState(values) {
        var _a, _b;
        this.runtimeState = Object.assign(Object.assign(Object.assign({}, this.runtimeState), values), { pid: process.pid, worker: this.workerKey, protocol: CoreDeploymentProtocols_1.CoreDeploymentProtocols.queueHandoff, concurrency: (_b = (_a = this.workerConfig) === null || _a === void 0 ? void 0 : _a.concurrency) !== null && _b !== void 0 ? _b : 1, handoffs_completed: this.jobsHandedOff });
        const target = process.env.WEBFRAMEZ_QUEUE_STATE_FILE;
        if (!target)
            return;
        const temporary = `${target}.${process.pid}.tmp`;
        fs_1.default.writeFileSync(temporary, JSON.stringify(this.runtimeState), { mode: 0o600 });
        fs_1.default.renameSync(temporary, target);
    }
    log(message) {
        this.writeln(`[${this.workerKey} | ${(0, moment_timezone_1.default)()
            .tz(this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin")
            .format("YY-MM-DD HH:mm:ss")}] ${message}`);
    }
    formatAutomationCommand(automation) {
        if (automation.jobclass === "BackupRunJob" && automation.payload && automation.payload.backupKey) {
            return `backup:run ${automation.payload.backupKey}`;
        }
        return automation.jobclass || "unknown";
    }
    formatAutomationExecution(execution) {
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
    logRegisteredAutomation() {
        const automations = this.getWorkerAutomation();
        if (!automations || automations.length < 1) {
            this.log("Registered automations: none");
            return;
        }
        this.log("Registered automations:");
        for (const automation of automations) {
            const command = this.formatAutomationCommand(automation);
            const executions = automation.executions && Array.isArray(automation.executions) && automation.executions.length > 0
                ? automation.executions.map((execution) => this.formatAutomationExecution(execution)).join(", ")
                : "no executions";
            this.log(`- ${command}: ${executions}`);
        }
    }
    handle() {
        return __awaiter(this, void 0, void 0, function* () {
            const workerKey = this.getOption("worker");
            if (!workerKey || typeof workerKey !== "string" || workerKey.trim() === "") {
                this.error("You must specify a worker key using --worker=<worker_key>");
                this.workerHadError = true;
                return;
            }
            this.workerConfig = Config_1.Config.get("queue.workers." + workerKey);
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
            QueueWorkerCapacity_1.QueueWorkerCapacity.validate(this.workerConfig);
            this.workerKey = workerKey;
            this.startTime = (0, moment_timezone_1.default)().tz(this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin");
            if (!this.init()) {
                this.workerHadError = true;
                return;
            }
            process.on("SIGTERM", this.stopSignal);
            process.on("SIGINT", this.stopSignal);
            this.workerOperationId = WebframezHooks_1.WebframezHooks.createOperationId("worker");
            try {
                yield WebframezHooks_1.WebframezHooks.emit("queue.worker.start", {
                    operationId: this.workerOperationId,
                    name: workerKey,
                    attributes: {
                        "webframez.queue.worker": workerKey,
                    },
                });
                this.log("Queue started");
                this.logRegisteredAutomation();
                yield this.run();
            }
            catch (e) {
                this.workerHadError = true;
                if (this.workerOperationId) {
                    yield WebframezHooks_1.WebframezHooks.emit("queue.worker.error", {
                        operationId: this.workerOperationId,
                        name: workerKey,
                        status: "error",
                        error: e,
                        attributes: {
                            "webframez.queue.worker": workerKey,
                        },
                    });
                }
                yield ErrorHandler_1.ErrorHandler.report(e, {
                    scope: "command",
                    source: "queue.worker.run",
                    command: {
                        signature: this.constructor.signature,
                        className: this.constructor.name,
                        args: this.args,
                    },
                    metadata: {
                        worker: this.workerKey,
                    },
                });
                this.error(`Queue run failed: ${e instanceof Error ? e.message : String(e)}`);
            }
            finally {
                this.stopping = true;
                for (const wake of this.wakeWaiters)
                    wake();
                yield this.automationRun;
                try {
                    if (!this.workerHadError && this.workerOperationId) {
                        yield WebframezHooks_1.WebframezHooks.emit("queue.worker.end", {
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
                }
                finally {
                    process.off("SIGTERM", this.stopSignal);
                    process.off("SIGINT", this.stopSignal);
                }
            }
        });
    }
    init() {
        // Register Job-Types
        for (let entry of QueueJobsRegisty_1.QueueJobsRegisty.getJobs()) {
            this.jobTypes[entry.name] = entry;
        }
        if (!this.canStart()) {
            return false;
        }
        if (!fs_1.default.existsSync((0, FileFunctions_1.storageDir)("queue"))) {
            fs_1.default.mkdirSync((0, FileFunctions_1.storageDir)("queue"), { recursive: true });
        }
        const filePath = (0, FileFunctions_1.storageDir)("queue", `worker_${this.workerInstanceKey}.json`);
        let lastLogFile = null;
        if (fs_1.default.existsSync(filePath)) {
            try {
                const json = JSON.parse(fs_1.default.readFileSync(filePath, "utf-8"));
                if (json && typeof json === "object") {
                    lastLogFile = json;
                }
            }
            catch (e) {
                console.error(e);
            }
        }
        fs_1.default.writeFileSync(filePath, JSON.stringify(Object.assign(Object.assign({ worker: this.workerKey, config: this.workerConfig, pid: process.pid, started_at: new Date(), status: "waiting" }, (lastLogFile && lastLogFile.log_file ? { log_file: lastLogFile.log_file } : {})), (lastLogFile && lastLogFile.autorestart ? { autorestart: true } : {}))), "utf-8");
        if (lastLogFile && lastLogFile.autorestart) {
            this.autorestart = true;
        }
        return true;
    }
    canStart() {
        const filePath = (0, FileFunctions_1.storageDir)("queue", `worker_${this.workerInstanceKey}.json`);
        if (!fs_1.default.existsSync(filePath)) {
            return true;
        }
        let file = null;
        try {
            file = JSON.parse(fs_1.default.readFileSync(filePath, "utf-8"));
        }
        catch (e) {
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
            }
            catch (e) {
                return false;
            }
        })();
        if (isRunning) {
            this.error(`Worker '${this.workerKey}' is already running (PID: ${file.pid} | Current-PID: ${process.pid}).`);
            return false;
        }
        return true;
    }
    random(min, max) {
        return Math.floor(Math.random() * (max - min + 1)) + min;
    }
    wait(ms) {
        return __awaiter(this, void 0, void 0, function* () {
            if (this.stopping)
                return;
            yield new Promise((resolve) => {
                const done = () => {
                    clearTimeout(timer);
                    this.wakeWaiters.delete(done);
                    resolve();
                };
                const timer = setTimeout(done, ms);
                this.wakeWaiters.add(done);
            });
        });
    }
    waitRun(delay = 1000) {
        return __awaiter(this, void 0, void 0, function* () {
            this.updateWorkerStatus({
                status: "waiting",
                status_at: new Date().toISOString(),
                current_job: null,
                current_job_number: null,
            });
            yield this.wait(delay);
            return true;
        });
    }
    cancelRun(jobId, job) {
        return __awaiter(this, void 0, void 0, function* () {
            const connection = yield DBConnection_1.DBConnection.getConnection();
            yield DBConnection_1.DBConnection.documentStore(connection).collection("queue_jobs").updateOne(Object.assign({ _id: jobId }, ((job === null || job === void 0 ? void 0 : job.queue_lease) ? { "queue_lease.token": job.queue_lease.token } : {})), (0, QueuePolicy_1.queueOutcome)(job || {}, { status: "canceled", ended_at: new Date() }));
            return this.waitRun();
        });
    }
    updateWorkerStatus(values) {
        var _a, _b, _c, _d, _e, _f;
        const jobs = [...this.activeJobs.values()];
        values = Object.assign(Object.assign(Object.assign({}, values), (Config_1.Config.get("queue.monitoring") === true ? { queue_metrics: QueueMonitor_1.QueueMonitor.snapshot() } : {})), { concurrency: (_b = (_a = this.workerConfig) === null || _a === void 0 ? void 0 : _a.concurrency) !== null && _b !== void 0 ? _b : 1, active_jobs: jobs, active_count: jobs.length, current_job: (_d = (_c = jobs[0]) === null || _c === void 0 ? void 0 : _c.id) !== null && _d !== void 0 ? _d : null, current_job_number: (_f = (_e = jobs[0]) === null || _e === void 0 ? void 0 : _e.number) !== null && _f !== void 0 ? _f : null });
        if (jobs.length && values.status === "waiting")
            values.status = "running";
        if (this.stopping && values.status !== "stopped")
            values = Object.assign(Object.assign({}, values), { status: "draining" });
        this.publishRuntimeState(values);
        const filePath = (0, FileFunctions_1.storageDir)("queue", `worker_${this.workerInstanceKey}.json`);
        if (!fs_1.default.existsSync(filePath))
            return;
        const json = JSON.parse(fs_1.default.readFileSync(filePath, "utf-8"));
        for (const key in values) {
            json[key] = values[key];
        }
        fs_1.default.writeFileSync(filePath, JSON.stringify(json), "utf-8");
    }
    getWorkerAutomation() {
        const out = [];
        if (this.workerConfig && this.workerConfig.automation && Array.isArray(this.workerConfig.automation)) {
            out.push(...this.workerConfig.automation);
        }
        if (Config_1.Config.get("backup")) {
            try {
                out.push(...new BackupManager_1.BackupManager().getAutomationEntries(this.workerKey || undefined));
            }
            catch (e) {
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
        if (this.workerConfig.includeBackupJobs !== false && Config_1.Config.get("backup") && !jobclasses.includes("BackupRunJob")) {
            jobclasses.push("BackupRunJob");
        }
        return jobclasses;
    }
    getWorkerTimezone() {
        return this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin";
    }
    getAutomationExecutionPayload(automation, options) {
        return automation.payload || (options && options.payload)
            ? Object.assign(Object.assign({}, (automation.payload ? automation.payload : {})), (options && options.payload ? options.payload : {})) : null;
    }
    createAutomationEntry(automation, type, value, options, executionIdentifier, executionKey, dueAt, automationIndex = 0) {
        return Object.assign(Object.assign({}, automation), { automationIndex, _execution: {
                key: `${automation.jobclass}_${executionKey}${executionIdentifier ? "_" + executionIdentifier : ""}_${type === "every_x_secs" ? dueAt.valueOf() : dueAt.format("YYYY-MM-DD_HH:mm")}`,
                type: type,
                value: value,
                identifier: executionIdentifier,
                scheduled_at: dueAt.toDate(),
                payload: this.getAutomationExecutionPayload(automation, options),
            } });
    }
    checkWorkerAutomation(since, until) {
        const workerAutomation = this.getWorkerAutomation();
        if (!workerAutomation || workerAutomation.length < 1) {
            return null;
        }
        const out = [];
        const seconds = [];
        const timezone = this.getWorkerTimezone();
        const now = until ? until.clone().tz(timezone) : (0, moment_timezone_1.default)().tz(timezone);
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
            for (const execution of (0, AutomationSchedule_1.getDueAutomationExecutions)(automation.executions, checkedSince, now, timezone, automation.identifier || null)) {
                // Run bounded sub-minute checks before longer scans due in the same pass.
                const target = execution.type === "every_x_secs" && automation.probeTimeoutMs !== undefined ? seconds : out;
                target.push(this.createAutomationEntry(automation, execution.type, execution.value, execution.options, execution.identifier, execution.executionKey, execution.dueAt, automationIndex));
            }
        }
        return seconds.length ? seconds.concat(out) : out;
    }
    dispatchAutomation(connection, automation) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!(yield this.automationGate.allows(automation, this.jobTypes[automation.jobclass], this.drain.signal, this.workerKey)))
                return;
            if (this.checkStop())
                return;
            const existingJob = yield DBConnection_1.DBConnection.documentStore(connection).collection("queue_jobs").findOne({
                is_automated: true,
                automation_key: automation._execution.key,
            });
            if (existingJob) {
                return;
            }
            // Create the automation job
            const now = (0, moment_timezone_1.default)().tz(this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin");
            const newJob = {
                _id: yield DBConnection_1.DBConnection.objectId(crypto_1.default.createHash("sha256").update("queue-automation:" + automation._execution.key).digest("hex").slice(0, 24)),
                jobclass: automation.jobclass,
                number: yield this.getNextJobNumber(connection),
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
            if (this.checkStop())
                return;
            const jobs = DBConnection_1.DBConnection.documentStore(connection).collection("queue_jobs");
            const rule = (0, QueuePolicy_1.queueOptions)(automation.jobclass).deduplication;
            if (rule)
                return (0, QueueDispatch_1.dispatchGrouped)(jobs, newJob, rule);
            try {
                yield jobs.insertOne(newJob);
            }
            catch (error) {
                // Concurrent replicas may schedule the same occurrence; the primary key arbitrates.
                const existing = yield DBConnection_1.DBConnection.documentStore(connection).collection("queue_jobs").findOne({ _id: newJob._id });
                if (!existing)
                    throw error;
            }
        });
    }
    runAutomation() {
        return __awaiter(this, void 0, void 0, function* () {
            if (this.getWorkerAutomation().length < 1) {
                return;
            }
            try {
                let automationChecking = true;
                const connection = yield DBConnection_1.DBConnection.getConnection();
                while (automationChecking) {
                    if (this.checkStop()) {
                        automationChecking = false;
                        break;
                    }
                    const now = (0, moment_timezone_1.default)().tz(this.getWorkerTimezone());
                    const checkedSince = this.lastAutomationCheckAt
                        ? this.lastAutomationCheckAt.clone()
                        : now.clone().startOf("minute").subtract(1, "millisecond");
                    this.lastAutomationCheckAt = now.clone();
                    const checkAutomation = this.checkWorkerAutomation(checkedSince, now);
                    if (!checkAutomation || checkAutomation.length < 1) {
                        yield this.wait(5000);
                        continue;
                    }
                    for (let automation of checkAutomation) {
                        if (this.checkStop())
                            break;
                        if (!automation || !automation.jobclass || !automation._execution || !automation._execution.key) {
                            continue;
                        }
                        try {
                            yield this.dispatchAutomation(connection, automation);
                        }
                        catch (error) {
                            // A broken automation must not permanently stop this worker's scheduler.
                            yield ErrorHandler_1.ErrorHandler.report(error, { scope: "command", source: "queue.worker.dispatch",
                                metadata: { worker: this.workerKey, jobclass: automation.jobclass } });
                        }
                    }
                    // Include probe time in the polling period instead of accumulating it on every tick.
                    const elapsed = Math.max(0, Date.now() - now.valueOf());
                    yield this.wait(Math.max(0, 5000 - elapsed));
                }
            }
            catch (e) {
                yield ErrorHandler_1.ErrorHandler.report(e, {
                    scope: "command",
                    source: "queue.worker.automation",
                    command: {
                        signature: this.constructor.signature,
                        className: this.constructor.name,
                        args: this.args,
                    },
                    metadata: {
                        worker: this.workerKey,
                    },
                });
            }
        });
    }
    getNextJobNumber(connection) {
        return __awaiter(this, void 0, void 0, function* () {
            const lastJob = yield DBConnection_1.DBConnection.documentStore(connection)
                .collection("queue_jobs")
                .findOne({}, { sort: { number: -1 } });
            return lastJob ? (lastJob.number || 0) + 1 : 1;
        });
    }
    checkStop() {
        if (this.stopping)
            return true;
        if (!this.workerKey)
            return false;
        const stopFilePath = path_1.default.join((0, FileFunctions_1.storageDir)(), "queue", this.workerInstanceKey + ".stop");
        if (fs_1.default.existsSync(stopFilePath)) {
            if (this.autorestart) {
                fs_1.default.writeFileSync(path_1.default.join((0, FileFunctions_1.storageDir)(), "queue", this.workerKey + ".stop-autorestart"), JSON.stringify({ date: new Date() }));
            }
            this.requestStop();
            return true;
        }
        return false;
    }
    run() {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            const connection = yield DBConnection_1.DBConnection.getConnection();
            this.updateWorkerStatus({ status: "waiting", current_job: null });
            const classes = this.getWorkerJobclasses();
            const plan = QueueWorkerCapacity_1.QueueWorkerCapacity.slots(this.workerConfig, classes);
            for (const automation of this.getWorkerAutomation())
                (0, QueueAutomationGate_1.validateAutomationOptions)(automation);
            const coordinated = (0, QueuePolicy_1.validateQueueOptions)();
            if (coordinated)
                yield (0, QueueIndexes_1.verifyQueueIndexes)();
            let sweep;
            let recoveryTimer;
            if (this.workerKey && (0, QueuePolicy_1.requiresManagedRecovery)(classes)) {
                const jobs = DBConnection_1.DBConnection.documentStore(connection).collection("queue_jobs");
                const worker = this.workerKey;
                const recover = () => {
                    if (sweep || this.stopping)
                        return;
                    sweep = (0, QueueManagedLease_1.recoverManagedJobs)(jobs, worker)
                        .catch(error => ErrorHandler_1.ErrorHandler.report(error, { scope: "command", source: "queue.worker.recovery", metadata: { worker } }))
                        .then(() => undefined)
                        .finally(() => { sweep = undefined; });
                };
                recover();
                recoveryTimer = setInterval(recover, Math.min(15000, ((_a = this.workerConfig.leaseSeconds) !== null && _a !== void 0 ? _a : 60) * 1000 / 3));
            }
            this.automationRun = this.runAutomation();
            const monitor = setInterval(() => this.checkStop(), 1000);
            const stopPool = (0, QueuePressure_1.monitorPool)(plan.length, plan.filter(Boolean).length, () => this.activeJobs.size, () => DBConnection_1.DBConnection.documentStore(connection).collection("queue_jobs"));
            try {
                const slots = plan.map(reserved => QueueExecutionContext_1.QueueExecutionContext.withDrainSignal(this.drain.signal, () => this.runSlot(connection, coordinated, reserved))
                    .catch(error => { this.requestStop(); throw error; }));
                // Never exit while another slot is still persisting its outcome.
                const results = yield Promise.allSettled(slots);
                const failed = results.find(result => result.status === "rejected");
                if (failed)
                    throw failed.reason;
            }
            finally {
                stopPool === null || stopPool === void 0 ? void 0 : stopPool();
                clearInterval(monitor);
                if (recoveryTimer)
                    clearInterval(recoveryTimer);
                yield sweep;
            }
        });
    }
    runSlot(connection, coordinated, reserved) {
        var _a, _b, _c;
        return __awaiter(this, void 0, void 0, function* () {
            const leaseSeconds = (_a = this.workerConfig.leaseSeconds) !== null && _a !== void 0 ? _a : 60;
            const idleMax = (_b = this.workerConfig.maxIdleMs) !== null && _b !== void 0 ? _b : 1000;
            const idleMin = (_c = this.workerConfig.minIdleMs) !== null && _c !== void 0 ? _c : Math.min(250, idleMax);
            let idle = idleMin;
            while (true) {
                const now = (0, moment_timezone_1.default)().tz(this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin");
                if (this.checkStop()) {
                    this.log(`Worker ${this.workerKey} received stop signal.`);
                    break;
                }
                if (!QueueWorkerCapacity_1.QueueWorkerCapacity.available(this.workerConfig)) {
                    (0, QueuePressure_1.pressure)("blocked");
                    yield this.wait(1000);
                    continue;
                }
                const executionKey = (0, moment_timezone_1.default)()
                    .tz(this.workerConfig.timezone ? this.workerConfig.timezone : "Europe/Berlin")
                    .format("YYYYMMDDHHmmss") + StringFunctions_1.StringFunctions.random(24);
                const routed = this.getWorkerJobclasses();
                if (reserved && routed && !routed.includes(reserved))
                    throw new Error("Reserved queue class no longer routed: " + reserved);
                const workerJobclasses = reserved ? [reserved] : routed;
                const jobs = DBConnection_1.DBConnection.documentStore(connection).collection("queue_jobs");
                const job = yield (0, QueueDispatch_1.claimJob)(jobs, {
                    status: "pending",
                    jobclass: (workerJobclasses === null || workerJobclasses === void 0 ? void 0 : workerJobclasses.length) ? { $in: workerJobclasses } : { $ne: null },
                    worker: { $in: [null, this.workerKey] },
                    $or: [{ not_before: null }, { not_before: { $lte: now.toDate() } }],
                }, { status: "running", started_at: now.toDate(), worker: this.workerKey, embedded_queue: false }, coordinated, leaseSeconds);
                // A signal can arrive while the atomic claim is in flight. Return that claim before executing it.
                if (this.checkStop()) {
                    if (job === null || job === void 0 ? void 0 : job._id)
                        yield DBConnection_1.DBConnection.documentStore(connection).collection("queue_jobs").updateOne(Object.assign({ _id: job._id, status: "running", worker: this.workerKey }, (job.queue_lease ? { "queue_lease.token": job.queue_lease.token } : {})), (0, QueuePolicy_1.queueOutcome)(job, { status: "pending", started_at: null }));
                    break;
                }
                if (!job || !job.jobclass || !job._id) {
                    this.currentJob = null;
                    if (job && job._id) {
                        yield this.cancelRun(job._id, job);
                    }
                    else {
                        yield this.waitRun(idle);
                        idle = Math.min(idleMax, idle * 2);
                    }
                    continue;
                }
                idle = idleMin;
                const lease = job.queue_lease
                    ? new QueueManagedLease_1.QueueManagedLease(jobs, job._id, job.queue_lease, leaseSeconds, this.drain.signal) : undefined;
                const owned = () => { var _a; return (_a = lease === null || lease === void 0 ? void 0 : lease.filter()) !== null && _a !== void 0 ? _a : { _id: job._id }; };
                this.activeJobs.set(String(job._id), { id: String(job._id), number: job.number });
                try {
                    this.log(`Start Job #${job.number} - ${job.jobclass}` +
                        (job.automation_execution
                            ? ` (${job.automation_execution.type}: ${job.automation_execution.value}${job.automation_execution.identifier ? " - " + job.automation_execution.identifier : ""})`
                            : ""));
                    const startedAt = new Date();
                    this.updateWorkerStatus({
                        status: "running",
                        status_at: new Date().toISOString(),
                        current_job: job._id.toString(),
                        current_job_number: job.number,
                    });
                    const owner = { worker: this.workerKey, instance: this.workerInstanceKey, pid: process.pid, generation: this.generation };
                    job.handoffs = QueueHandoff_1.QueueHandoff.resume(job.handoffs, owner, startedAt);
                    const previousAttempts = QueueRetryPolicy_1.QueueRetryPolicy.attempts(job);
                    const previousFailures = QueueRetryPolicy_1.QueueRetryPolicy.failures(job);
                    job.first_started_at = QueueRetryPolicy_1.QueueRetryPolicy.startedAt(job, startedAt);
                    job.attempts_made = previousAttempts + 1;
                    job.failed_attempts = previousFailures;
                    job.executions = [
                        { key: executionKey, worker: this.workerKey, owner, status: "running", started_at: startedAt },
                        ...(job.executions && job.executions.length > 0 ? job.executions : []),
                    ];
                    const startWrite = yield jobs.updateOne(owned(), {
                        $set: Object.assign(Object.assign({}, (lease ? { "queue_lease.started": true } : {})), { started_at: startedAt, ended_at: null, first_started_at: job.first_started_at, attempts_made: job.attempts_made, failed_attempts: job.failed_attempts, executions: job.executions, handoffs: job.handoffs }),
                    });
                    if (lease && (!startWrite.matchedCount || lease.lost))
                        continue;
                    this.currentJob = {
                        _id: job._id.toString(),
                        execution_key: executionKey,
                        started_at: startedAt,
                        job_executions_count: job.executions.length,
                    };
                    let retryPolicy = null;
                    let jobInstance = null;
                    let jobNotification = null;
                    const jobType = this.jobTypes && this.jobTypes[job.jobclass] ? this.jobTypes[job.jobclass] : null;
                    const jobOperationId = WebframezHooks_1.WebframezHooks.createOperationId("job");
                    yield ErrorHandler_1.ErrorHandler.withContext({ scope: "job", operationId: jobOperationId, job: { id: String(job._id), number: job.number, jobclass: job.jobclass, worker: this.workerKey, instance: process.env.WEBFRAMEZ_QUEUE_INSTANCE, attempt: job.attempts_made } }, () => __awaiter(this, void 0, void 0, function* () {
                        var _d;
                        yield WebframezHooks_1.WebframezHooks.emit("queue.job.start", {
                            operationId: jobOperationId,
                            parentOperationId: this.workerOperationId,
                            name: job.jobclass,
                            attributes: {
                                "webframez.queue.job": job.jobclass,
                                "webframez.queue.worker": this.workerKey,
                            },
                        });
                        const settle = (0, QueueTiming_1.bindQueueAttempt)(jobOperationId, job);
                        let acknowledging = false;
                        const timing = { jobclass: job.jobclass, created_at: job.created_at, not_before: job.not_before };
                        try {
                            jobInstance = jobType ? new jobType() : null;
                            retryPolicy = QueueRetryPolicy_1.QueueRetryPolicy.resolve(job.jobclass, jobType, yield ((_d = jobInstance === null || jobInstance === void 0 ? void 0 : jobInstance.retryPolicy) === null || _d === void 0 ? void 0 : _d.call(jobInstance, job)));
                            if (lease === null || lease === void 0 ? void 0 : lease.lost)
                                return;
                            if (job.retry_exhaustion_attempts)
                                throw new QueueRetryLimitError_1.QueueRetryLimitError("Retry exhaustion finalization pending.");
                            QueueRetryPolicy_1.QueueRetryPolicy.assertCanRun(retryPolicy, job, previousAttempts, startedAt);
                            if (job.notification_queue_job) {
                                jobNotification = yield QueueJobNotification_1.QueueJobNotification.start(job);
                            }
                            if (!jobType) {
                                throw new Error(`QueueError: Invalid job-type ${job.jobclass}`);
                            }
                            if (lease === null || lease === void 0 ? void 0 : lease.lost)
                                return;
                            const result = yield ErrorHandler_1.ErrorHandler.withContext({ scope: "job", operationId: jobOperationId, job: { id: String(job._id), number: job.number, jobclass: job.jobclass, worker: this.workerKey, instance: process.env.WEBFRAMEZ_QUEUE_INSTANCE, attempt: job.attempts_made } }, () => {
                                var _a;
                                return QueueExecutionContext_1.QueueExecutionContext.withDrainSignal((_a = lease === null || lease === void 0 ? void 0 : lease.signal) !== null && _a !== void 0 ? _a : this.drain.signal, () => QueueExecutionContext_1.QueueExecutionContext.run(job.execution_context, () => jobInstance.handle(job)));
                            });
                            if (lease === null || lease === void 0 ? void 0 : lease.lost)
                                return;
                            const endedAt = new Date();
                            job.status = "finished";
                            job.ended_at = endedAt;
                            job.executions[0].status = "finished";
                            job.executions[0].ended_at = endedAt;
                            job.executions[0].log = jobInstance.getLog();
                            job.executions[0].duration_ms = (0, moment_timezone_1.default)().diff((0, moment_timezone_1.default)(startedAt), "milliseconds");
                            if (result === null || result === void 0 ? void 0 : result.__queue_handoff) {
                                if (!this.drain.signal.aborted)
                                    throw new Error("Queue handoff requires a draining worker.");
                                job.status = "pending";
                                job.ended_at = null;
                                job.not_before = endedAt;
                                job.attempts_made = previousAttempts;
                                job.executions[0].status = "handed_off";
                                job.handoffs = QueueHandoff_1.QueueHandoff.release(job.handoffs, owner, endedAt);
                            }
                            else if (result && typeof result === "object" && result.__execute_again) {
                                job.status = "pending";
                                job.ended_at = null;
                                job.not_before = QueueRetryPolicy_1.QueueRetryPolicy.rescheduleAt(retryPolicy, job, job.attempts_made, result.__execute_again, endedAt);
                            }
                            acknowledging = true;
                            if (jobNotification) {
                                yield NotificationService_1.NotificationService.setChangingStatus(jobNotification, job.status === "pending" ? "pending" : "success");
                            }
                            if (lease === null || lease === void 0 ? void 0 : lease.lost)
                                return;
                            const successWrite = yield jobs.updateOne(owned(), (0, QueuePolicy_1.queueOutcome)(job, {
                                status: job.status,
                                ended_at: job.ended_at,
                                not_before: job.status === "pending" ? job.not_before : null,
                                executions: [...job.executions],
                                attempts_made: job.attempts_made,
                                handoffs: job.handoffs,
                                handoff_count: job.handoffs.length,
                            }, jobInstance.queueEmpty === true));
                            if ((successWrite === null || successWrite === void 0 ? void 0 : successWrite.matchedCount) === 0)
                                return;
                            lease === null || lease === void 0 ? void 0 : lease.close();
                            QueueMonitor_1.QueueMonitor.settled(timing, startedAt, job.status, false, jobInstance.queueEmpty === true);
                            settle === null || settle === void 0 ? void 0 : settle(job.executions[0].status === "handed_off" ? "handoff" :
                                job.status === "pending" ? "rescheduled" : "finished");
                            this.jobsSucceeded++;
                            if (result === null || result === void 0 ? void 0 : result.__queue_handoff)
                                this.jobsHandedOff++;
                            yield WebframezHooks_1.WebframezHooks.emit("queue.job.end", {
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
                        }
                        catch (e) {
                            if (lease === null || lease === void 0 ? void 0 : lease.lost)
                                return;
                            if (lease && acknowledging) {
                                yield lease.uncertainOutcome(timing.jobclass);
                                yield ErrorHandler_1.ErrorHandler.report(e, { scope: "job", source: "queue.worker.acknowledgement",
                                    job: { id: String(job._id), jobclass: timing.jobclass, worker: this.workerKey } });
                                return;
                            }
                            yield WebframezHooks_1.WebframezHooks.emit("queue.job.error", {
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
                                ? QueueRetryPolicy_1.QueueRetryPolicy.retryAt(retryPolicy, job, job.attempts_made, job.failed_attempts, e, endedAt)
                                : null;
                            let recovered = false;
                            const exhausted = retryPolicy && (e instanceof QueueRetryLimitError_1.QueueRetryLimitError
                                || retryPolicy.retryOn !== "never" && (e === null || e === void 0 ? void 0 : e.retryable) !== false && (retryPolicy.retryOn === "all" || (e === null || e === void 0 ? void 0 : e.retryable) === true)
                                    && !retryAt);
                            if (lease === null || lease === void 0 ? void 0 : lease.lost)
                                return;
                            if (exhausted && (jobInstance === null || jobInstance === void 0 ? void 0 : jobInstance.onRetryExhausted) && (job.retry_exhaustion_attempts || 0) < retryPolicy.maxFinalizationAttempts) {
                                job.retry_exhaustion_attempts = (job.retry_exhaustion_attempts || 0) + 1;
                                try {
                                    recovered = (yield QueueExecutionContext_1.QueueExecutionContext.run(job.execution_context, () => jobInstance.onRetryExhausted(job, e))) === "finished";
                                    job.retry_exhaustion_error = null;
                                }
                                catch (finalizationError) {
                                    if ((finalizationError === null || finalizationError === void 0 ? void 0 : finalizationError.retryable) !== false && job.retry_exhaustion_attempts < retryPolicy.maxFinalizationAttempts) {
                                        retryAt = new Date(endedAt.getTime() + retryPolicy.delaySeconds * 1000);
                                    }
                                    job.retry_exhaustion_error = finalizationError instanceof Error ? finalizationError.message : "Queue exhaustion finalization failed.";
                                    yield ErrorHandler_1.ErrorHandler.report(finalizationError, { scope: "job", source: "queue.retry.exhausted", job: { number: job.number, jobclass: job.jobclass } });
                                }
                            }
                            yield ErrorHandler_1.ErrorHandler.report(e, {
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
                                    retryAt: (retryAt === null || retryAt === void 0 ? void 0 : retryAt.toISOString()) || null,
                                },
                                metadata: {
                                    executionKey: executionKey,
                                },
                            });
                            if (lease === null || lease === void 0 ? void 0 : lease.lost)
                                return;
                            let notificationFailureStatusSaved = false;
                            if (jobNotification) {
                                try {
                                    yield NotificationService_1.NotificationService.setChangingStatus(jobNotification, recovered ? "success" : retryAt ? "pending" : "error", recovered ? undefined : errorMessage);
                                    notificationFailureStatusSaved = true;
                                }
                                catch (notificationError) {
                                    yield ErrorHandler_1.ErrorHandler.report(notificationError, {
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
                            if (lease === null || lease === void 0 ? void 0 : lease.lost)
                                return;
                            if (!recovered && !retryAt && !notificationFailureStatusSaved && job.notification_queue_job && job._notification) {
                                try {
                                    const notificationFound = yield NotificationService_1.NotificationService.setQueueJobFailureStatus(job._notification, job.notification_key === QueueJobNotification_1.QueueJobNotification.key ? QueueJobNotification_1.QueueJobNotification.failure : errorMessage);
                                    if (!notificationFound) {
                                        throw new Error(`Notification queue-job '${job._id.toString()}' references a missing notification '${job._notification.toString()}'.`);
                                    }
                                }
                                catch (notificationError) {
                                    yield ErrorHandler_1.ErrorHandler.report(notificationError, {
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
                            job.executions[0].duration_ms = (0, moment_timezone_1.default)().diff((0, moment_timezone_1.default)(startedAt), "milliseconds");
                            if (jobInstance) {
                                job.executions[0].log = jobInstance.getLog();
                            }
                            if (lease === null || lease === void 0 ? void 0 : lease.lost)
                                return;
                            const failureWrite = yield jobs.updateOne(owned(), (0, QueuePolicy_1.queueOutcome)(job, {
                                status: job.status,
                                ended_at: job.ended_at,
                                not_before: job.not_before,
                                failed_attempts: job.failed_attempts,
                                retry_exhaustion_error: job.retry_exhaustion_error || null,
                                retry_exhaustion_attempts: job.retry_exhaustion_attempts || 0,
                                executions: [...job.executions],
                            }));
                            if ((failureWrite === null || failureWrite === void 0 ? void 0 : failureWrite.matchedCount) === 0)
                                return;
                            lease === null || lease === void 0 ? void 0 : lease.close();
                            QueueMonitor_1.QueueMonitor.settled(timing, startedAt, job.status, !!retryAt);
                            settle === null || settle === void 0 ? void 0 : settle(recovered ? "recovered" : retryAt ? "retry" : "failed");
                            this.jobsFailed++;
                            this.log(recovered ? `Reconciled Job #${job.number} - ${job.jobclass} at retry exhaustion` : retryAt
                                ? `Retry Job #${job.number} - ${job.jobclass} at ${retryAt.toISOString()} (attempt ${job.attempts_made}/${retryPolicy.maxAttempts}, error ${job.failed_attempts}/${retryPolicy.maxErrorRetries + 1})`
                                : `Failed Job #${job.number} - ${job.jobclass} - ${(job.executions[0].duration_ms / 1000).toFixed(2)}s`);
                        }
                        finally {
                            // Idempotent. A failed persistence step has no trustworthy outcome.
                            settle === null || settle === void 0 ? void 0 : settle();
                        }
                    }));
                    this.jobsExecuted++;
                    this.currentJob = null;
                    this.updateWorkerStatus({
                        status: "waiting",
                        last_job: job._id.toString(),
                    });
                }
                finally {
                    lease === null || lease === void 0 ? void 0 : lease.close();
                    this.activeJobs.delete(String(job._id));
                    this.updateWorkerStatus({ status: "waiting" });
                }
                // Refill immediately. Yield to signals and other slots even with a synchronous adapter.
                yield new Promise(resolve => setImmediate(resolve));
            }
        });
    }
}
exports.QueueWorkerCommand = QueueWorkerCommand;
// Command
QueueWorkerCommand.signature = "queue:worker";
QueueWorkerCommand.description = "Runs a specific queue worker";
