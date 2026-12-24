const { createServer } = require("node:http");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const assert = require("node:assert/strict");
const { QueueWorkerCommand } = require("../dist/Commands/QueueWorkerCommand");
const { BaseQueueJob, DBConnection, Config } = require("../dist");
const { startCallMetrics } = require("../call-metrics");
(async () => {
    const mode = process.argv[2],
        delayed = process.argv[3] === "delayed",
        n = delayed ? 500 : 50000,
        warm = n / 10,
        interval = n / 20;
    assert.ok(["off", "base", "on", "down"].includes(mode));
    let sent = 0,
        count = 0,
        writes = 0,
        offset = 0;
    const wall = Date.now;
    offset = 1000 - (wall() % 30000);
    Date.now = () => wall() + offset;
    const server = createServer(async (req, res) => {
        let wire = "";
        for await (const chunk of req) wire += chunk;
        const batch = JSON.parse(wire);
        if (batch.jobs) sent += batch.jobs.reduce((s, r) => s + r[1], 0);
        res.writeHead(200, { "x-wfz-calls": "1", "x-wfz-queue": "1", "x-wfz-pressure": "1" }).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const endpoint = "http://127.0.0.1:" + server.address().port;
    if (mode === "down") server.close();
    const metrics = startCallMetrics({
        enabled: mode !== "off",
        queueOnly: mode !== "base",
        queueDetails: mode !== "base",
        queuePressure: mode !== "base",
        token: randomBytes(32).toString("hex"),
        endpoint,
        revision: 1,
        catalog: ["queue.job:Example"],
    });
    const worker = new QueueWorkerCommand({ arguments: [], options: {} });
    worker.workerKey = process.argv[4] || "fixture";
    worker.workerConfig = {};
    worker.jobTypes = {
        Example: class extends BaseQueueJob {
            async handle() { if (delayed) await new Promise(resolve => setTimeout(resolve, 5)); }
        },
    };
    worker.updateWorkerStatus = worker.log = () => {};
    worker.runAutomation = async () => {};
    worker.getWorkerJobclasses = () => ["Example"];
    worker.checkStop = () => worker.stopping;
    let begin, cpu, at;
    const samples = [];
    // Current workers refill immediately. waitRun is only used for idle slots.
    let boundary = Promise.resolve();
    worker.updateWorkerStatus = state => {
        if (state.last_job !== "fixture") return;
        boundary = completed();
    };
    async function completed() {
        if (count > warm) samples.push(performance.now() - at);
        if (count === warm + n) worker.requestStop();
        if (count % interval === 0) {
            offset += 30000;
            if (count === warm || count === warm + n) await metrics?.flush();
            else void metrics?.flush();
        }
        if (count === warm) {
            begin = performance.now();
            cpu = process.cpuUsage();
            sent = 0;
        }
    }
    const collection = {
        findOneAndUpdate: async (_, update) => {
            await boundary;
            count++;
            at = performance.now();
            return {
                _id: "fixture",
                number: 1,
                jobclass: "Example",
                created_at: update.$set.started_at,
                started_at: update.$set.started_at,
            };
        },
        updateOne: async () => {
            writes++;
            return { matchedCount: 1 };
        },
    };
    Config.get = () => ({});
    DBConnection.getConnection = async () => ({});
    DBConnection.documentStore = () => ({ collection: () => collection });
    await worker.run();
    await boundary;
    const elapsed = performance.now() - begin,
        usage = process.cpuUsage(cpu);
    assert.equal(writes, 2 * (warm + n));
    if (mode === "on") assert.equal(sent, n);
    console.log(
        mode,
        Math.round((n * 1000) / elapsed),
        samples.sort((a, b) => a - b)[Math.floor(n * 0.95)].toFixed(4),
        Math.round((usage.user + usage.system) / 1000),
        (process.memoryUsage.rss() / 1048576).toFixed(1),
    );
    metrics?.stop();
    server.close();
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
