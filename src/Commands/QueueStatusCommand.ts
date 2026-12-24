import { QueueMonitor } from "../Queue/QueueMonitor";
import fs from "fs";
import path from "path";
import { Config } from "../Config";
import { ConsoleCommand } from "./ConsoleCommand";
import { storageDir } from "../Functions/FileFunctions";

export class QueueStatusCommand extends ConsoleCommand {
    static signature = "queue:status";
    static description = "Displays the status of the queue workers";

    async handle() {
        const config = Config.get("queue");
        if (!config || !config.workers || Object.keys(config.workers).length < 1) {
            this.error("No queue workers configured.");
            return;
        }

        const includeJobs = !!this.getOption("jobs");
        if (includeJobs) this.writeln(JSON.stringify(await QueueMonitor.depth()));
        const dir = path.join(storageDir(), "queue");
        const files = includeJobs && fs.existsSync(dir) ? fs.readdirSync(dir) : [];
        const workers = [];
        let maxWorkerKeyLength = 0;
        for (const key of Object.keys(config.workers)) {
            const instances = files.filter(name => name.startsWith("worker_" + key + "--") && name.endsWith(".json"))
                .map(name => name.slice("worker_".length, -".json".length));
            if (!instances.length || files.includes("worker_" + key + ".json")) instances.push(key);
            for (const worker of instances) {
                const statusPath = path.join(dir, "worker_" + worker + ".json");
                let details: any;
                if (fs.existsSync(statusPath)) {
                    try {
                        details = JSON.parse(fs.readFileSync(statusPath, "utf8"));
                    } catch (error: any) {
                        this.error("Error reading status for worker " + worker + ": " + error.message);
                    }
                }
                const pid = parseInt(details?.pid);
                let status = "inactive";
                if (pid > 0) {
                    try {
                        process.kill(pid, 0);
                        status = "running";
                    } catch { /* No live process for this status file. */ }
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
                this.writeln(
                    workerKeyPadded +
                        `[color=${worker.status === "running" ? "green" : "red"}]` +
                        worker.status.padEnd(9, " ") +
                        "[/color]" +
                        (worker.pid && worker.status === "running"
                            ? "[color=grey]PID: " +
                              (worker.pid ? worker.pid.toString() : "N/A").padEnd(8, " ") +
                              "[/color]"
                            : "")
                );
                if (includeJobs && worker.details) {
                    const { active_count, concurrency, queue_metrics } = worker.details;
                    this.writeln(JSON.stringify({ active_count, concurrency, queue_metrics }));
                }
            }
        } else {
            this.writeln("[color=red]No workers found.[/color]");
        }
    }
}
