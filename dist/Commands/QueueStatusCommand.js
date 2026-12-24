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
exports.QueueStatusCommand = void 0;
const QueueMonitor_1 = require("../Queue/QueueMonitor");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const Config_1 = require("../Config");
const ConsoleCommand_1 = require("./ConsoleCommand");
const FileFunctions_1 = require("../Functions/FileFunctions");
class QueueStatusCommand extends ConsoleCommand_1.ConsoleCommand {
    handle() {
        return __awaiter(this, void 0, void 0, function* () {
            const config = Config_1.Config.get("queue");
            if (!config || !config.workers || Object.keys(config.workers).length < 1) {
                this.error("No queue workers configured.");
                return;
            }
            const includeJobs = !!this.getOption("jobs");
            if (includeJobs)
                this.writeln(JSON.stringify(yield QueueMonitor_1.QueueMonitor.depth()));
            const dir = path_1.default.join((0, FileFunctions_1.storageDir)(), "queue");
            const files = includeJobs && fs_1.default.existsSync(dir) ? fs_1.default.readdirSync(dir) : [];
            const workers = [];
            let maxWorkerKeyLength = 0;
            for (const key of Object.keys(config.workers)) {
                const instances = files.filter(name => name.startsWith("worker_" + key + "--") && name.endsWith(".json"))
                    .map(name => name.slice("worker_".length, -".json".length));
                if (!instances.length || files.includes("worker_" + key + ".json"))
                    instances.push(key);
                for (const worker of instances) {
                    const statusPath = path_1.default.join(dir, "worker_" + worker + ".json");
                    let details;
                    if (fs_1.default.existsSync(statusPath)) {
                        try {
                            details = JSON.parse(fs_1.default.readFileSync(statusPath, "utf8"));
                        }
                        catch (error) {
                            this.error("Error reading status for worker " + worker + ": " + error.message);
                        }
                    }
                    const pid = parseInt(details === null || details === void 0 ? void 0 : details.pid);
                    let status = "inactive";
                    if (pid > 0) {
                        try {
                            process.kill(pid, 0);
                            status = "running";
                        }
                        catch ( /* No live process for this status file. */_a) { /* No live process for this status file. */ }
                    }
                    maxWorkerKeyLength = Math.max(maxWorkerKeyLength, worker.length);
                    workers.push({ worker, status, pid, details });
                }
            }
            this.writeln("Queue Workers Status:");
            if (workers && workers.length > 0) {
                workers.sort((a, b) => a.worker.localeCompare(b.worker));
                for (let worker of workers) {
                    const workerKeyPadded = "[color=blue]" + (worker.worker + ":").padEnd(maxWorkerKeyLength + 2, " ") + "[/color] ";
                    this.writeln(workerKeyPadded +
                        `[color=${worker.status === "running" ? "green" : "red"}]` +
                        worker.status.padEnd(9, " ") +
                        "[/color]" +
                        (worker.pid && worker.status === "running"
                            ? "[color=grey]PID: " +
                                (worker.pid ? worker.pid.toString() : "N/A").padEnd(8, " ") +
                                "[/color]"
                            : ""));
                    if (includeJobs && worker.details) {
                        const { active_count, concurrency, queue_metrics } = worker.details;
                        this.writeln(JSON.stringify({ active_count, concurrency, queue_metrics }));
                    }
                }
            }
            else {
                this.writeln("[color=red]No workers found.[/color]");
            }
        });
    }
}
exports.QueueStatusCommand = QueueStatusCommand;
QueueStatusCommand.signature = "queue:status";
QueueStatusCommand.description = "Displays the status of the queue workers";
