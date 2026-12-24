const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { BaseQueueJob, Config, DBConnection, Queue, QueueExecutionContext, QueueJobsRegisty, QueueMonitor, queueIndexes, queueOutcome } = require("../dist");
const { claimJob } = require("../dist/Queue/QueueDispatch");
const { QueueWorkerCommand } = require("../dist/Commands/QueueWorkerCommand");
const { ErrorHandler } = require("../dist/ErrorHandling/ErrorHandler");

const url = process.env.WFZ_QUEUE_TEST_MONGO_URL;

test("MongoDB arbitrates concurrent queue producers and worker slots", { skip: !url, timeout: 60000 }, async t => {
    assert.match(url, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/);
    const { MongoClient, ObjectId } = require("mongodb");
    const client = await new MongoClient(url, { dbName: "wfz_queue_" + randomUUID().replaceAll("-", "") }).connect();
    const db = client.db(), jobs = db.collection("queue_jobs");
    const before = Config.configs;
    t.after(async () => { Config.configs = before; await db.dropDatabase(); await client.close(); });
    t.mock.method(DBConnection, "getConnection", async () => ({ client }));
    t.mock.method(DBConnection, "documentStore", () => db);
    t.mock.method(DBConnection, "objectId", async value => new ObjectId(value));
    t.mock.method(ErrorHandler, "report", async () => {});
    for (const { key, options } of queueIndexes) await jobs.createIndex(key, options);
    const key = job => job.payload.scope;
    const queue = { monitoring: true, jobs: {
        Unique: { deduplication: { mode: "unique", key }, retention: true },
        Refresh: { deduplication: { mode: "latest", key }, retention: true },
        Debounce: { deduplication: { mode: "debounce", key, delaySeconds: 10, maxWaitSeconds: 20 } },
        Limited: { concurrency: 2 },
        Managed: { concurrency: 1, retention: true, deduplication: { mode: "latest", key: "all" } },
    } };
    Config.configs = { queue };
    const seen = [];
    class Unique extends BaseQueueJob {
        async handle(job) {
            assert.equal((await send("Unique", "a", 888))._id, job._id);
            this.queueEmpty = true;
        }
    }
    class Refresh extends BaseQueueJob {
        async handle(job) {
            seen.push(job.payload.version);
            if (job.payload.version === 3 && job.attempts_made === 1) {
                await send("Refresh", "a", 4);
                await send("Refresh", "a", 5);
                await Queue.runOnce(["Refresh"]);
                throw Object.assign(Error("busy"), { retryable: true });
            }
        }
    }
    class Debounce extends BaseQueueJob {}
    class Limited extends BaseQueueJob {}
    class Other extends BaseQueueJob {}
    class Managed extends BaseQueueJob {}
    QueueJobsRegisty.registerJob([Unique, Refresh, Debounce, Limited, Other, Managed]);
    const send = (name, scope, version) => Queue.enqueue(name, { payload: { scope, version } });
    const ready = jobclass => ({ jobclass, status: "pending", $or: [{ not_before: null }, { not_before: { $lte: new Date() } }] });
    const claim = jobclass => claimJob(jobs, ready(jobclass), { status: "running" }, true);

    await t.test("32 simultaneous unique requests, including during execution, preserve one first payload", async () => {
        const ids = await Promise.all(Array.from({ length: 32 }, (_, i) => send("Unique", "a", i)));
        assert.equal(new Set(ids.map(row => row._id)).size, 1);
        assert.equal(await jobs.countDocuments({ jobclass: "Unique" }), 1);
        await Queue.runOnce(["Unique"]);
        const finished = await jobs.findOne({ _id: ids[0]._id });
        assert.equal(finished.status, "finished");
        assert.equal(finished.queue_expires_at - finished.ended_at, 86400000);
        assert.equal(finished.queue_waiting, undefined);
        assert.notEqual((await send("Unique", "a", 900))._id, finished._id);
    });

    await t.test("replacement never overwrites a retry or executes its successor concurrently", async () => {
        const original = await send("Refresh", "a", 1);
        await send("Refresh", "a", 2);
        assert.equal((await send("Refresh", "a", 3))._id, original._id);
        await Queue.runOnce(["Refresh"]);
        assert.deepEqual(seen, [3]);
        assert.equal(await jobs.countDocuments({ jobclass: "Refresh", status: "pending" }), 2);
        const row = await jobs.findOne({ _id: original._id });
        assert.equal(row.failed_attempts, 1);
        assert.ok(row.queue_active);
        assert.equal(row.queue_expires_at, undefined);
        assert.equal(await claim("Refresh"), null);
        await jobs.updateOne({ _id: row._id }, { $set: { not_before: new Date(0) } });
        await Queue.runOnce(["Refresh"]);
        await Queue.runOnce(["Refresh"]);
        assert.deepEqual(seen, [3, 3, 5]);
        assert.equal(await jobs.countDocuments({ jobclass: "Refresh", status: "finished", queue_expires_at: { $type: "date" } }), 2);
        assert.ok(QueueMonitor.snapshot().Refresh.coalesced >= 3);
    });

    await t.test("independent execution contexts, explicit IDs, and debounce hard deadline", async () => {
        const a = await QueueExecutionContext.run({ tenant: 1 }, () => send("Debounce", "same", 1));
        const b = await QueueExecutionContext.run({ tenant: 2 }, () => send("Debounce", "same", 2));
        assert.notEqual(a._id, b._id);
        assert.equal(a.not_before - a.created_at, 10000);
        const first = new Date(Date.now() - 15000);
        await jobs.updateOne({ _id: a._id }, { $set: { created_at: first } });
        const updated = await QueueExecutionContext.run({ tenant: 1 }, () => send("Debounce", "same", 3));
        assert.equal(updated._id, a._id);
        assert.equal(updated.not_before - first, 20000);
        assert.equal(await claim("Debounce"), null);
        assert.equal((await Queue.enqueue("Debounce", { _id: "direct", payload: 1 })).payload, 1);
        assert.equal((await Queue.enqueue("Debounce", { _id: "direct", payload: 2 })).payload, 1);
    });

    await t.test("global class slots bound parallel claims and never block another class", async () => {
        await Promise.all(Array.from({ length: 12 }, (_, i) => send("Limited", "a", i)));
        const claims = (await Promise.all(Array.from({ length: 12 }, () => claim("Limited")))).filter(Boolean);
        assert.equal(claims.length, 2);
        assert.equal(new Set(claims.map(row => row.queue_slot)).size, 2);
        await send("Other", "x", 1);
        assert.equal((await claim({ $in: ["Other", "Limited"] })).jobclass, "Other");
        const depth = (await QueueMonitor.depth()).find(row => row._id === "Limited");
        assert.deepEqual([depth.running, depth.pending, depth.delayed], [2, 10, 0]);
        await jobs.updateOne({ _id: claims[0]._id }, queueOutcome(claims[0], { status: "finished", ended_at: new Date() }));
        assert.ok((await claim("Limited")).queue_slot);
        await jobs.updateOne({ _id: claims[1]._id }, { $set: { embedded_queue: true, lease_until: new Date(0) } });
        await Queue.runOnce(["Limited"]);
        assert.equal(await jobs.countDocuments({ jobclass: "Limited", status: "running" }), 1);
    });

    await t.test("managed replicas coalesce scheduler occurrences and release ownership after failure", async () => {
        const worker = new QueueWorkerCommand();
        worker.workerKey = "managed";
        worker.workerConfig = { jobclasses: ["Managed"], concurrency: 3 };
        worker.updateWorkerStatus = worker.log = () => {};
        worker.runAutomation = async () => {};
        const tick = i => worker.dispatchAutomation({}, { jobclass: "Managed", _execution: {
            key: "scheduled-" + i, scheduled_at: new Date(i * 1000), payload: { i },
        } });
        await Promise.all(Array.from({ length: 12 }, (_, i) => tick(i + 1)));
        assert.equal(await jobs.countDocuments({ jobclass: "Managed" }), 1);
        assert.equal((await jobs.findOne({ jobclass: "Managed" })).payload.i, 12);
        worker.jobTypes.Managed = class extends BaseQueueJob {
            async handle() {
                await tick(13);
                await tick(14);
                worker.requestStop();
                throw Error("terminal failure");
            }
        };
        await worker.run();
        const failed = await jobs.findOne({ jobclass: "Managed", status: "failed" });
        assert.equal(failed.queue_expires_at - failed.ended_at, 30 * 86400000);
        assert.equal(failed.queue_active, undefined);
        assert.equal(failed.queue_slot, undefined);
        const next = await claim("Managed");
        assert.equal(next.payload.i, 14);
    });
});
