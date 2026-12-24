const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { hostname } = require("node:os");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: sleep } = require("node:timers/promises");
const { BaseQueueJob, Config, DBConnection, Queue, QueueExecutionContext, QueueJobsRegisty, QueueMonitor,
    queueIndexes, resolveQueueReview, validateQueueOptions } = require("../dist");
const { claimJob } = require("../dist/Queue/QueueDispatch");
const { QueueWorkerCapacity } = require("../dist/Queue/QueueWorkerCapacity");
const { QueueWorkerCommand } = require("../dist/Commands/QueueWorkerCommand");
const { QueueManagedLease, recoverManagedJobs } = require("../dist/Queue/QueueManagedLease");
const { ErrorHandler } = require("../dist/ErrorHandling/ErrorHandler");

const url = process.env.WFZ_QUEUE_TEST_MONGO_URL;

function managed(jobTypes, options = {}) {
    const worker = new QueueWorkerCommand();
    worker.workerKey = "managed";
    worker.workerConfig = { minIdleMs: 10, maxIdleMs: 30, leaseSeconds: 3, jobclasses: Object.keys(jobTypes), ...options };
    worker.updateWorkerStatus = worker.log = () => {};
    worker.checkStop = () => worker.stopping;
    worker.runAutomation = async () => {};
    Object.assign(worker.jobTypes, jobTypes);
    return worker;
}

async function until(predicate) {
    const deadline = Date.now() + 5000;
    while (!await predicate()) {
        if (Date.now() > deadline) throw Error("Condition not reached: " + predicate);
        await sleep(10);
    }
}

async function setup(t, policy) {
    assert.match(url, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/);
    const { MongoClient } = require("mongodb");
    const client = await new MongoClient(url, { dbName: "wfz_managed_" + randomUUID().replaceAll("-", "") }).connect();
    const db = client.db(), jobs = db.collection("queue_jobs");
    const before = Config.configs;
    t.after(async () => { Config.configs = before; await db.dropDatabase(); await client.close(); });
    t.mock.method(DBConnection, "getConnection", async () => ({ client }));
    t.mock.method(DBConnection, "documentStore", () => db);
    t.mock.method(ErrorHandler, "report", async () => {});
    for (const { key, options } of queueIndexes) await jobs.createIndex(key, options);
    Config.configs = { queue: { jobs: policy, monitoring: true } };
    return jobs;
}

test("class reservations and managed leases reject unsafe configurations without changing defaults", t => {
    const before = Config.configs;
    t.after(() => { Config.configs = before; });
    assert.deepEqual(QueueWorkerCapacity.slots({}), [undefined]);
    const classes = ["Fast", "Slow"];
    assert.deepEqual(QueueWorkerCapacity.slots({ concurrency: 3, reservedSlots: { Fast: 1 } }, classes), ["Fast", undefined, undefined]);
    for (const reservedSlots of [{ Fast: 3 }, { Fast: 2 }, { Unknown: 1 }, { Fast: 1.1 }, { Fast: 0 }, [], null]) {
        assert.throws(() => Queue.createWorker(classes, { concurrency: 2, reservedSlots }), /reserv/i);
    }
    for (const leaseSeconds of [0, 2, 1.1, 86401]) assert.throws(() => QueueWorkerCapacity.validate({ leaseSeconds }));
    for (const rule of [{ recovery: "always" }, { maxRecoveries: -1 }, { maxRecoveries: 101 }, { maxRecoveries: 1.5 }]) {
        Config.configs = { queue: { jobs: { Scan: rule } } };
        assert.throws(validateQueueOptions, /recovery/);
    }
});

test("only measured probes and bounded scheduler samples appear when monitoring is enabled", t => {
    const before = Config.configs;
    t.after(() => { Config.configs = before; });
    Config.configs = { queue: {} };
    QueueMonitor.probed("Ignored", 200);
    QueueMonitor.schedulerDelay("Ignored", 500);
    assert.equal(QueueMonitor.snapshot().Ignored, undefined);
    Config.configs.queue.monitoring = true;
    for (let i = 0; i < 300; i++) {
        QueueMonitor.probed("Window", i);
        QueueMonitor.schedulerDelay("Window", 2 * i);
    }
    const row = QueueMonitor.snapshot().Window;
    assert.deepEqual([row.probes, row.probeAverageMs, row.probeMaxMs, row.probeP95Ms], [300, 149.5, 299, 287]);
    assert.deepEqual([row.scheduled, row.schedulerDelayP95Ms], [300, 574]);
    assert.equal(Object.values(row).some(Array.isArray), false);
});

test("an outage that outlasts the lease aborts the owner even when a heartbeat hangs", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 10000 });
    let requests = 0;
    const lease = new QueueManagedLease({ updateOne: () => { requests++; return new Promise(() => {}); } },
        "a", { token: "x", expires: new Date(13000) }, 3, new AbortController().signal);
    t.mock.timers.tick(2999);
    assert.equal(requests, 1);
    assert.equal(lease.signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(lease.signal.aborted, true);
    assert.equal(lease.lost, true);
});

test("competing sweepers requeue a dead local owner once and fence abandoned or ambiguous attempts", { skip: !url }, async t => {
    const jobs = await setup(t, { Scan: { recovery: "retry" }, Mail: { recovery: "manual", retention: true } });
    const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
    await once(child, "exit");
    const dead = child.pid;
    const expired = (_id, lease = {}, row = {}) => ({
        _id, worker: "managed", status: "running", jobclass: "Scan", embedded_queue: false,
        queue_slot: _id, queue_active: _id, executions: [{ status: "running" }],
        queue_lease: { token: _id, host: hostname(), pid: dead, started: true, recovery: "retry", expires: new Date(1), ...lease },
        ...row,
    });
    await jobs.insertMany([
        expired("dead"), expired("unstarted", { started: false, pid: process.pid }),
        expired("other-host", { host: "different-host" }), expired("live", { pid: process.pid }),
        expired("mail", { recovery: "manual" }, { jobclass: "Mail" }),
        expired("notification", {}, { notification_queue_job: true }),
        expired("limit", {}, { queue_recoveries: 1 }), expired("previous-manual", { recovery: "manual" }),
        expired("different", {}, { worker: "another" }), expired("unexpired", { expires: new Date(Date.now() + 60000) }),
        expired("embedded", {}, { embedded_queue: true }), { _id: "legacy", status: "running", embedded_queue: false, worker: "managed" },
    ]);
    await Promise.all(Array.from({ length: 10 }, () => recoverManagedJobs(jobs, "managed")));
    for (const _id of ["dead", "unstarted"]) {
        const job = await jobs.findOne({ _id });
        assert.equal(job.status, "pending");
        assert.equal(job.queue_recoveries, 1);
        assert.equal(job.queue_lease, undefined);
        assert.equal(job.queue_slot, undefined);
        assert.equal(job.queue_active, _id);
    }
    assert.equal((await jobs.findOne({ _id: "dead" })).executions[0].status, "interrupted");
    assert.equal(await jobs.countDocuments({ status: "running" }), 4);
    for (const _id of ["other-host", "live", "notification", "mail", "limit", "previous-manual"]) {
        const job = await jobs.findOne({ _id });
        assert.equal(job.status, "failed");
        assert.equal(job.queue_review.token, _id);
        assert.equal(job.queue_active, _id);
        assert.equal(job.queue_slot, undefined);
        assert.equal(job.queue_expires_at, undefined);
    }
    const depth = await QueueMonitor.depth();
    assert.equal(depth.find(row => row._id === "Scan").awaitingReview, 5);
    assert.equal(depth.find(row => row._id === "Mail").awaitingReview, 1);
    assert.equal(QueueMonitor.snapshot().Scan.recovered, 2);
    assert.equal(QueueMonitor.snapshot().Scan.reviewRequired, 5);
    assert.equal(await resolveQueueReview(jobs, "mail", "stale", "pending"), false);
    const resolutions = await Promise.all(["finished", "failed"].map(outcome => resolveQueueReview(jobs, "mail", "mail", outcome)));
    assert.equal(resolutions.filter(Boolean).length, 1);
    const mail = await jobs.findOne({ _id: "mail" });
    assert.equal(mail.queue_active, undefined);
    assert.ok(mail.queue_expires_at > mail.ended_at);
    assert.equal(await resolveQueueReview(jobs, "limit", "limit", "pending"), true);
    assert.equal((await jobs.findOne({ _id: "limit" })).queue_active, "limit");
});

test("two worker replicas recover a pre-start crash and keep one long handler alive beyond the initial expiry", { skip: !url, timeout: 15000 }, async t => {
    const jobs = await setup(t, { Long: { recovery: "retry", concurrency: 1 } });
    await jobs.insertOne({ _id: "long", jobclass: "Long", status: "pending", created_at: new Date() });
    const original = await claimJob(jobs, { status: "pending" }, { status: "running", worker: "managed", embedded_queue: false }, true, 3);
    await jobs.updateOne({ _id: "long" }, { $set: { "queue_lease.expires": new Date(0) } });
    let calls = 0, release;
    const barrier = new Promise(resolve => { release = resolve; });
    class Long extends BaseQueueJob {
        async handle() { calls++; await barrier; }
    }
    const workers = [managed({ Long }), managed({ Long })];
    const pending = workers.map(worker => worker.run());
    try {
        await until(() => calls > 0);
        const first = await jobs.findOne({ _id: "long" });
        assert.notEqual(first.queue_lease.token, original.queue_lease.token);
        assert.equal(first.queue_lease.started, true);
        assert.equal(first.queue_recoveries, 1);
        await sleep(3250);
        await recoverManagedJobs(jobs, "managed");
        const running = await jobs.findOne({ _id: "long" });
        assert.equal(running.status, "running");
        assert.ok(running.queue_lease.expires > first.queue_lease.expires);
        assert.equal(calls, 1);
    } finally {
        workers.forEach(worker => worker.requestStop());
        release();
        await Promise.all(pending);
    }
    const finished = await jobs.findOne({ _id: "long" });
    assert.equal(finished.status, "finished");
    assert.equal(finished.attempts_made, 1);
    assert.equal(finished.queue_lease, undefined);
    assert.equal(finished.queue_slot, undefined);
});

test("a stale owner cannot start a reclaimed job, acknowledge success or reschedule a failure", { skip: !url }, async t => {
    const jobs = await setup(t, { Fenced: { recovery: "retry" } });
    for (const action of ["start", "success", "failure", "heartbeat"]) {
        await jobs.insertOne({ _id: action, jobclass: "Fenced", status: "pending", created_at: new Date() });
        let calls = 0, aborted = false;
        const replace = () => jobs.updateOne({ _id: action }, { $set: { "queue_lease.token": "successor" } });
        const worker = managed({ Fenced: class extends BaseQueueJob {
            async handle() {
                calls++;
                await replace();
                if (action === "heartbeat") {
                    const signal = QueueExecutionContext.drainSignal;
                    await until(() => signal.aborted);
                    aborted = true;
                }
                worker.requestStop();
                if (action === "failure") throw Object.assign(Error("Retry"), { retryable: true });
            }
        } });
        if (action === "start") {
            const update = jobs.updateOne.bind(jobs);
            const patch = t.mock.method(jobs, "updateOne", async (filter, values, ...rest) => {
                if (values.$set?.["queue_lease.started"]) {
                    await update({ _id: action }, { $set: { "queue_lease.token": "successor" } });
                    worker.requestStop();
                }
                return update(filter, values, ...rest);
            });
            const store = t.mock.method(DBConnection.documentStore({}), "collection", () => jobs);
            try { await worker.run(); } finally { patch.mock.restore(); store.mock.restore(); }
        } else await worker.run();
        const latest = await jobs.findOne({ _id: action });
        assert.equal(latest.status, "running");
        assert.equal(latest.queue_lease.token, "successor");
        assert.equal(calls, action === "start" ? 0 : 1);
        assert.equal(aborted, action === "heartbeat");
    }
});

for (const kind of ["managed", "embedded"]) {
    test(kind + " reservations admit urgent work while slow handlers occupy the shared slots", { skip: !url, timeout: 10000 }, async t => {
        const jobs = await setup(t, {});
        const seen = [];
        let release;
        const barrier = new Promise(resolve => { release = resolve; });
        class Slow extends BaseQueueJob {
            async handle(job) { seen.push(job._id); await barrier; }
        }
        class Fast extends BaseQueueJob {
            async handle(job) { seen.push(job._id); }
        }
        t.mock.method(QueueJobsRegisty, "getJobOrFail", name => ({ Fast, Slow })[name]);
        const options = { concurrency: 3, reservedSlots: { Fast: 1 }, intervalMs: 15 };
        const insert = (id, name) => jobs.insertOne({ _id: id, jobclass: name, created_at: new Date(), status: "pending" });
        for (let i = 0; i < 5; i++) await insert("s" + i, "Slow");
        const worker = managed({ Fast, Slow }, options);
        const pool = kind === "embedded" && Queue.createWorker(["Slow", "Fast"], options);
        const run = !pool && worker.run();
        try {
            await until(() => seen.length >= 2);
            await insert("f1", "Fast");
            await insert("f2", "Fast");
            await until(() => seen.includes("f2"));
            await until(() => seen.includes("f1"));
            assert.deepEqual(seen.slice(2).sort(), ["f1", "f2"]);
            assert.equal(await jobs.countDocuments({ status: "pending", jobclass: "Slow" }), 3);
        } finally {
            const stop = pool ? pool.stop({ drain: true }) : (worker.requestStop(), run);
            release();
            await stop;
        }
    });
}

test("depth excludes future time from wait and flags expired owners and blocked classes", { skip: !url }, async t => {
    const jobs = await setup(t, { Blocked: { concurrency: 1 } });
    const now = new Date();
    const row = { jobclass: "Blocked", created_at: new Date(+now - 70000) };
    await jobs.insertMany([
        { ...row, status: "pending", not_before: new Date(+now - 3000) },
        { ...row, status: "pending", not_before: new Date(+now + 60000) },
        { ...row, status: "running", queue_slot: "Blocked:0", queue_lease: { expires: new Date(0) }, started_at: new Date(+now - 20000) },
        { ...row, jobclass: "Other", status: "running" },
    ]);
    const [blocked, other] = await QueueMonitor.depth(now);
    assert.deepEqual([blocked.delayed, blocked.oldestReadyMs, blocked.oldestRunningMs, blocked.blockedByLimit,
        blocked.occupiedSlots, blocked.expiredLeases], [1, 3000, 20000, true, 1, 1]);
    assert.deepEqual([other.expiredLeases, other.oldestReadyMs, other.blockedByLimit], [0, null, false]);
});

test("an ambiguous success write never triggers a second execution even under retryOn all", { skip: !url }, async t => {
    const jobs = await setup(t, { Send: { recovery: "manual", retry: { retryOn: "all" }, retention: true } });
    t.mock.method(DBConnection.documentStore({}), "collection", () => jobs);
    const update = jobs.updateOne.bind(jobs);
    t.mock.method(jobs, "updateOne", async (filter, values, ...rest) => {
        if (values.$set?.status === "finished") {
            if (filter._id === "committed") await update(filter, values, ...rest);
            throw Object.assign(Error("connection dropped"), { retryable: true });
        }
        return update(filter, values, ...rest);
    });
    let calls = 0;
    for (const _id of ["committed", "unknown"]) {
        await jobs.insertOne({ _id, status: "pending", jobclass: "Send", created_at: new Date(), queue_active: _id });
        const worker = managed({ Send: class extends BaseQueueJob {
            async handle() { calls++; worker.requestStop(); }
        } });
        await worker.run();
    }
    const committed = await jobs.findOne({ _id: "committed" });
    assert.equal(committed.status, "finished");
    assert.equal(committed.queue_review, undefined);
    const unknown = await jobs.findOne({ _id: "unknown" });
    assert.equal(unknown.status, "failed");
    assert.equal(unknown.queue_review.reason, "acknowledgement");
    assert.equal(unknown.queue_expires_at, undefined);
    assert.equal(unknown.queue_active, "unknown");
    assert.equal(calls, 2);
    assert.equal(await jobs.countDocuments({ status: "pending" }), 0);
});

test("hard exits after a persisted effect recover the scan without replaying mail or losing ownership history",
    { skip: !url, timeout: 20000 }, async t => {
        const jobs = await setup(t, {
            CrashScan: { recovery: "retry", concurrency: 1 },
            CrashMail: { recovery: "manual", concurrency: 1 },
        });
        const effects = DBConnection.documentStore({}).collection("effects");
        const names = ["CrashScan", "CrashMail"];
        await jobs.insertMany(names.map(name => ({ _id: name, jobclass: name, status: "pending", created_at: new Date() })));
        await Promise.all(names.map(async name => {
            const child = spawn(process.execPath, [require.resolve("../test-support/queue-crash-worker.cjs"), url, jobs.dbName, name],
                { stdio: ["ignore", "ignore", "inherit"], timeout: 10000 });
            const [code] = await once(child, "exit");
            assert.equal(code, 71);
        }));
        assert.equal(await jobs.countDocuments({ status: "running", "queue_lease.started": true }), 2);
        await jobs.updateMany({ status: "running" }, { $set: { "queue_lease.expires": new Date(0) } });
        const attempts = [];
        class CrashScan extends BaseQueueJob {
            async handle(job) {
                attempts.push(job.jobclass);
                // A safe scanner consults its durable journal before doing any work.
                if (!await effects.findOne({ jobId: job._id })) await effects.insertOne({ jobId: job._id });
            }
        }
        class CrashMail extends BaseQueueJob {
            async handle(job) {
                attempts.push(job.jobclass);
                await effects.insertOne({ jobId: job._id });
            }
        }
        const workers = [managed({ CrashScan, CrashMail }), managed({ CrashScan, CrashMail })];
        const running = workers.map(worker => worker.run());
        try {
            await until(async () => await jobs.countDocuments({ status: { $in: ["failed", "finished"] } }) === 2);
        } finally {
            workers.forEach(worker => worker.requestStop());
            await Promise.all(running);
        }
        assert.deepEqual(attempts, ["CrashScan"]);
        assert.equal(await effects.countDocuments(), 2);
        const scan = await jobs.findOne({ _id: "CrashScan" });
        assert.deepEqual(scan.executions.map(entry => entry.status), ["finished", "interrupted"]);
        assert.equal(scan.queue_recoveries, 1);
        assert.equal((await jobs.findOne({ _id: "CrashMail" })).queue_review.reason, "lease_expired");
    });

test("pressure is opt-in and never scans without queue_depth or reads job contents", { skip: !url }, async t => {
    const { observePressure, monitorPool } = require("../dist/Hooks/QueuePressure");
    const jobs = await setup(t, {});
    assert.equal(monitorPool(4, 1, () => 1, () => assert.fail()), undefined);
    const events = [];
    observePressure((...args) => events.push(args), true);
    t.after(() => observePressure());
    await jobs.insertMany(Array.from({ length: 300 }, (_, i) => ({
        status: "pending", jobclass: "Hidden", not_before: new Date(i < 100 ? 0 : Date.now() + 60000),
    })));
    const stop = monitorPool(4, 1, () => 2, () => jobs);
    t.after(stop);
    await until(() => events.length === 2);
    assert.deepEqual(events, [["slots", 4, 1, 2], ["depth", 257, 157]]);
    stop();
    await jobs.dropIndex("queue_depth");
    let attempted = false;
    const second = monitorPool(4, 1, () => 0, () => ({
        aggregate(pipeline, options) {
            assert.equal(options.hint, "queue_depth");
            return { async toArray() {
                try { return await jobs.aggregate(pipeline, options).toArray(); }
                finally { attempted = true; }
            }};
        },
    }));
    t.after(second);
    await until(() => attempted);
    assert.equal(events.length, 3);
    assert.deepEqual(events[2], ["slots", 4, 1, 0]);
});
