const test = require("node:test");
const assert = require("node:assert/strict");
const { Config, DBConnection, QueueMonitor, queueOutcome, queueIndexes, queuePolicyIndexes, validateQueueOptions, verifyQueueIndexes } = require("../dist");
const { claimJob } = require("../dist/Queue/QueueDispatch");
const { QueueWorkerCommand } = require("../dist/Commands/QueueWorkerCommand");
const { QueueWorkerCapacity } = require("../dist/Queue/QueueWorkerCapacity");
const { ErrorHandler } = require("../dist/ErrorHandling/ErrorHandler");

function config(t, queue) {
    const saved = Config.configs;
    Config.configs = { queue };
    t.after(() => { Config.configs = saved; });
}

test("the policy index subset leaves existing processing indexes and aliases untouched", () => {
    assert.deepEqual(queuePolicyIndexes.map(index => index.options.name).sort(),
        ["queue_active", "queue_depth", "queue_expiry", "queue_review", "queue_slot", "queue_waiting"]);
    assert.ok(queuePolicyIndexes.every(index => queueIndexes.includes(index) && index.collection === "queue_jobs"));
    assert.equal(new Set(queueIndexes.map(index => index.options.name)).size, 9);
});

test("AI coordination keeps unrelated worker claims atomic in one query", async t => {
    config(t, { jobs: {
        AiSkillsJob: { concurrency: 1 },
        AiBotsJob: { deduplication: { mode: "latest", key: "all" } },
        PaymentJob: { retry: { maxAttempts: 5 } },
        ImportJob: { retention: true },
    } });
    const calls = [];
    const jobs = {
        async findOne() { calls.push("select"); return null; },
        async findOneAndUpdate(filter, update, options) {
            calls.push("claim");
            assert.deepEqual(options.sort, { priority: -1, created_at: 1 });
            assert.equal(options.returnDocument, "after");
            assert.equal(update.$set.status, "running");
        },
    };
    for (const jobclass of [{ $in: ["PaymentJob", "ImportJob"] }, { $in: ["AiRunResumeJob"] },
        { $in: ["PaymentJob", "AiSkillsJob"] }, { $in: ["AiBotsJob"] }, { $ne: null }]) {
        await claimJob(jobs, { status: "pending", jobclass }, { status: "running" }, true);
    }
    assert.deepEqual(calls, ["claim", "claim", "select", "select", "select"]);
});

test("class coordination refuses unsafe options and missing unique indexes", async t => {
    config(t, {});
    for (const options of [{ concurrency: 0 }, { concurrency: 33 }, { retention: { finishedDays: -1 } },
        { deduplication: { mode: "unknown", key: "x" } }, { deduplication: { mode: "unique", key: " " } },
        { deduplication: { mode: "debounce", key: "x", delaySeconds: 30, maxWaitSeconds: 10 } }]) {
        Config.set("queue.jobs", { Test: options });
        assert.throws(() => validateQueueOptions(), /Invalid queue/);
    }
    for (const pair of [{ minIdleMs: 0 }, { maxIdleMs: 60001 }, { minIdleMs: 50, maxIdleMs: 20 }]) {
        assert.throws(() => QueueWorkerCapacity.validate(pair), /idle/);
    }
    Config.set("queue.jobs", { Test: { concurrency: 2 } });
    const indexes = [];
    let reads = 0;
    const client = { db: () => ({ collection: () => ({ listIndexes: () => ({ toArray: async () => { reads++; return indexes; } }) }) }) };
    t.mock.method(DBConnection, "getConnection", async () => ({ client }));
    await assert.rejects(verifyQueueIndexes(), /Missing queue_slot/);
    indexes.push(...queueIndexes.map(({ key, options }) => ({ key, ...options })));
    await Promise.all([verifyQueueIndexes(), verifyQueueIndexes()]);
    assert.equal(reads, 2);
});

test("expiry only applies to explicitly selected terminal jobs and keeps retry ownership", t => {
    config(t, { retention: { finishedDays: 11 }, jobs: { Scan: { retention: { emptyJobsDays: 2 } }, Invoice: { retention: false } } });
    const job = { jobclass: "Scan", queue_slot: "Scan:0", queue_active: "k" };
    const now = new Date();
    for (const [status, empty, days] of [["finished", true, 2], ["finished", false, 11], ["failed", false, 30], ["canceled", false, 7]]) {
        const outcome = queueOutcome(job, { status, ended_at: now }, empty);
        assert.equal(outcome.$set.queue_expires_at - now, days * 86400000);
        assert.deepEqual(outcome.$unset, { queue_slot: "", queue_active: "" });
    }
    assert.deepEqual(queueOutcome(job, { status: "pending" }), { $set: { status: "pending" }, $unset: { queue_slot: "" } });
    for (const jobclass of ["Invoice", "Unconfigured"]) {
        assert.equal(queueOutcome({ jobclass }, { status: "finished", ended_at: now }).$set.queue_expires_at, undefined);
    }
    const expiry = queueIndexes.find(entry => entry.options.expireAfterSeconds === 0);
    assert.deepEqual(expiry.options.partialFilterExpression.status.$in, ["finished", "failed", "canceled"]);
});

test("empty scheduler ticks avoid all queue reads and writes, failed probes fall back, stop cancels dispatch", async t => {
    config(t, { monitoring: true });
    const writes = [], errors = [];
    let reads = 0;
    const jobs = { findOne: async () => { reads++; }, insertOne: async row => writes.push(row) };
    t.mock.method(DBConnection, "documentStore", () => ({ collection: () => jobs }));
    t.mock.method(DBConnection, "objectId", async key => key);
    t.mock.method(ErrorHandler, "report", async error => errors.push(error));
    const worker = new QueueWorkerCommand();
    worker.workerConfig = {};
    worker.updateWorkerStatus = () => {};
    const scheduled_at = new Date();
    const entry = { jobclass: "Scan", _execution: { key: "scan1", scheduled_at, identifier: "id", payload: { count: 3 } } };
    let signal;
    for (let i = 0; i < 8640; i++) {
        await worker.dispatchAutomation({}, { ...entry, shouldDispatch: async context => {
            signal = context.signal;
            assert.equal(context.scheduledAt, scheduled_at);
            assert.equal(context.payload.count, 3);
            return false;
        } });
    }
    assert.equal(reads, 0);
    assert.equal(QueueMonitor.snapshot().Scan.skipped, 8640);
    await worker.dispatchAutomation({}, { ...entry, shouldDispatch: () => { throw Error("offline"); } });
    await worker.dispatchAutomation({}, { ...entry, shouldDispatch: () => true });
    await worker.dispatchAutomation({}, entry);
    assert.equal(errors.length, 1);
    assert.equal(QueueMonitor.snapshot().Scan.probeErrors, 1);
    assert.equal(writes.length, 3);
    assert.ok(writes.every(row => !("shouldDispatch" in row)));
    await worker.dispatchAutomation({}, { ...entry, shouldDispatch: () => { worker.requestStop(); return true; } });
    assert.equal(writes.length, 3);
    assert.equal(signal.aborted, true);
});

test("console only backs off while idle, resets after work, and monitors without payloads", async t => {
    config(t, { monitoring: true });
    const worker = new QueueWorkerCommand();
    const rows = [null, null, null, null, 1, 2, null];
    const waits = [], handled = [];
    const jobs = {
        async findOneAndUpdate() {
            const id = rows.shift();
            return id ? { _id: String(id), jobclass: "Build", created_at: new Date(Date.now() - 1500), payload: "SECRET" } : null;
        },
        async updateOne() { return { matchedCount: 1 }; },
    };
    t.mock.method(DBConnection, "documentStore", () => ({ collection: () => jobs }));
    worker.workerConfig = {};
    worker.updateWorkerStatus = worker.log = () => {};
    worker.waitRun = async delay => { waits.push(delay); if (!rows.length) worker.requestStop(); };
    worker.jobTypes.Build = class {
        async handle(job) { handled.push(job._id); this.queueEmpty = true; }
        getLog() { return null; }
    };
    await worker.runSlot({}, false);
    assert.deepEqual(handled, ["1", "2"]);
    assert.deepEqual(waits, [250, 500, 1000, 1000, 250]);
    const stats = QueueMonitor.snapshot();
    assert.equal(stats.Build.attempts, 2);
    assert.equal(stats.Build.empty, 2);
    assert.ok(stats.Build.waitP95Ms >= 1500);
    assert.doesNotMatch(JSON.stringify(stats), /SECRET/);
});

test("job status renders both managed replicas and avoids database queries in plain mode", async t => {
    const fs = require("node:fs");
    const path = require("node:path");
    const { QueueStatusCommand } = require("../dist/Commands/QueueStatusCommand");
    config(t, { workers: { background: {} } });
    const previous = process.env.STORAGE_DIR;
    const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "queue-status-"));
    process.env.STORAGE_DIR = dir;
    t.after(() => {
        if (previous === undefined) delete process.env.STORAGE_DIR;
        else process.env.STORAGE_DIR = previous;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    fs.mkdirSync(path.join(dir, "queue"));
    for (const replica of ["one", "two"]) {
        fs.writeFileSync(path.join(dir, "queue", "worker_background--" + replica + ".json"), JSON.stringify({
            pid: process.pid, concurrency: 2, active_count: 1, queue_metrics: { Build: { attempts: 7 } }, config: { secret: "hidden" },
        }));
    }
    const depth = t.mock.method(QueueMonitor, "depth", async () => [{ _id: "Build", pending: 9 }]);
    const cmd = new QueueStatusCommand();
    const lines = [];
    cmd.writeln = line => lines.push(line);
    await cmd.handle();
    assert.equal(depth.mock.callCount(), 0);
    cmd.args.options.jobs = true;
    await cmd.handle();
    assert.equal(depth.mock.callCount(), 1);
    const output = lines.join("\n");
    for (const value of ["background--one", "background--two", '"pending":9', '"attempts":7']) assert.ok(output.includes(value));
    assert.doesNotMatch(output, /hidden/);
});

test("embedded pool refills after a job and stops polling after one miss", async t => {
    const { Queue, QueueJobsRegisty, BaseQueueJob } = require("../dist");
    const { setImmediate: nextTurn } = require("node:timers/promises");
    config(t, {});
    let claims = 0, handled = 0;
    const jobs = {
        async updateMany() {},
        async findOneAndUpdate() {
            if (++claims > 3) return null;
            return { _id: String(claims), jobclass: "Refill" };
        },
        async updateOne() { return { matchedCount: 1 }; },
    };
    t.mock.method(DBConnection, "getDocumentStore", async () => ({ collection: () => jobs }));
    t.mock.method(QueueJobsRegisty, "getJobOrFail", () => class extends BaseQueueJob {
        async handle() { handled++; }
    });
    const pool = Queue.createWorker(["Refill"], { intervalMs: 60000 });
    t.after(() => pool.stop());
    for (let i = 0; i < 10; i++) await nextTurn();
    assert.deepEqual({ claims, handled }, { claims: 4, handled: 3 });
});
