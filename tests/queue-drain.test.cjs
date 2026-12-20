const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { QueueWorkerCommand } = require("../dist/Commands/QueueWorkerCommand");
const { Config, DBConnection } = require("../dist");

function worker(t, collection) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "queue-drain-"));
    const previous = { ...process.env };
    process.env.STORAGE_DIR = dir;
    process.env.WEBFRAMEZ_QUEUE_STATE_FILE = path.join(dir, "state.json");
    process.env.WEBFRAMEZ_QUEUE_INSTANCE = "instance-a";
    t.after(() => { for (const key of ["STORAGE_DIR", "WEBFRAMEZ_QUEUE_STATE_FILE", "WEBFRAMEZ_QUEUE_INSTANCE"]) {
        if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    } fs.rmSync(dir, { recursive: true, force: true }); });
    t.mock.method(Config, "get", () => ({ is_active: true }));
    t.mock.method(DBConnection, "getConnection", async () => ({}));
    t.mock.method(DBConnection, "documentStore", () => ({ collection: () => collection }));
    const command = new QueueWorkerCommand({ arguments: [], options: { worker: "default" } });
    command.log = () => {};
    command.logRegisteredAutomation = () => {};
    command.getWorkerJobclasses = () => null;
    command.runAutomation = async () => {};
    return { command, state: () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")) };
}

test("SIGTERM drains the current job and never claims a second job", async t => {
    let finishJob, started, claims = 0;
    const jobStarted = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { finishJob = resolve; });
    const updates = [];
    const { command, state } = worker(t, {
        findOneAndUpdate: async () => { claims++; return { _id: "job-1", number: 1, jobclass: "SlowJob" }; },
        updateOne: async (...args) => { updates.push(args); },
    });
    command.jobTypes.SlowJob = class { async handle() { started(); await gate; } getLog() { return []; } };
    const before = process.listenerCount("SIGTERM");
    const run = command.handle();
    await jobStarted;
    process.emit("SIGTERM");
    assert.equal(state().status, "draining");
    assert.equal(state().current_job, "job-1");
    assert.equal(claims, 1);
    finishJob();
    await run;
    assert.equal(state().status, "stopped");
    assert.equal(claims, 1);
    assert.ok(updates.some(([, update]) => update.$set.status === "finished"));
    assert.equal(process.listenerCount("SIGTERM"), before);
});

test("a stop during an in-flight claim returns the job without executing it", async t => {
    const updates = [];
    const { command } = worker(t, {
        findOneAndUpdate: async () => { command.requestStop(); return { _id: "claimed", jobclass: "NeverRun" }; },
        updateOne: async (...args) => { updates.push(args); },
    });
    command.jobTypes.NeverRun = class { handle() { assert.fail("job started after stop"); } };
    await command.handle();
    assert.deepEqual(updates[0][1].$set, { status: "pending", started_at: null });
});

test("idle SIGINT wakes polling and replicas have separate status files", async t => {
    let polled;
    const polling = new Promise(resolve => { polled = resolve; });
    const { command } = worker(t, { findOneAndUpdate: async () => { polled(); return null; } });
    const run = command.handle();
    await polling;
    process.emit("SIGINT");
    await run;
    assert.equal(command.workerInstanceKey, "default--instance-a");
    process.env.WEBFRAMEZ_QUEUE_INSTANCE = "instance-b";
    const replica = new QueueWorkerCommand();
    replica.workerKey = "default";
    assert.equal(replica.canStart(), true);
    delete process.env.WEBFRAMEZ_QUEUE_INSTANCE;
    assert.equal(replica.workerInstanceKey, "default");
});

test("concurrent schedulers insert one automation occurrence", async t => {
    const jobs = new Map();
    const collection = {
        findOne: async filter => filter._id ? jobs.get(filter._id) : null,
        insertOne: async job => { if (jobs.has(job._id)) throw new Error("duplicate primary key"); jobs.set(job._id, job); },
    };
    const { command: first } = worker(t, collection);
    t.mock.method(DBConnection, "objectId", async value => value);
    const second = new QueueWorkerCommand();
    for (const command of [first, second]) {
        command.workerKey = "default";
        command.workerConfig = {};
        command.runAutomation = QueueWorkerCommand.prototype.runAutomation;
        command.getWorkerAutomation = () => [{}];
        command.checkWorkerAutomation = () => [{ jobclass: "Scheduled", _execution: { key: "same-occurrence" } }];
        command.getNextJobNumber = async () => 1;
        command.wait = async () => { command.requestStop(); };
    }
    await Promise.all([first.runAutomation(), second.runAutomation()]);
    assert.equal(jobs.size, 1);
});

test("managed concurrency bounds active jobs and drains all isolated contexts", async t => {
    const { QueueExecutionContext } = require('../dist');
    const releases = [], signals = [], contexts = [];
    let claims = 0, full;
    const started = new Promise(resolve => { full = resolve; });
    const { command, state } = worker(t, {
        findOneAndUpdate: async () => ({ _id: `job-${++claims}`, number: claims, jobclass: 'Parallel', execution_context: { tenant: claims } }),
        updateOne: async () => ({}),
    });
    t.mock.method(Config, 'get', () => ({ is_active: true, concurrency: 2 }));
    command.jobTypes.Parallel = class {
        async handle() {
            signals.push(QueueExecutionContext.drainSignal);
            const before = QueueExecutionContext.capture();
            await new Promise(resolve => { releases.push(resolve); if (releases.length === 2) full(); });
            contexts.push([before.tenant, QueueExecutionContext.capture().tenant]);
        }
        getLog() { return null; }
    };
    const running = command.handle();
    await started;
    assert.equal(state().active_count, 2);
    assert.equal(claims, 2);
    command.requestStop();
    assert.ok(signals.every(signal => signal.aborted));
    releases[0]();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state().active_count, 1);
    assert.equal(state().status, 'draining');
    releases[1]();
    await running;
    assert.equal(claims, 2);
    assert.deepEqual(contexts, [[1, 1], [2, 2]]);
    assert.equal(state().active_count, 0);
});

test("repeated cooperative handoffs record each successor without exhausting attempts", async t => {
    const { BaseQueueJob, QueueExecutionContext } = require('../dist');
    const { startCallMetrics } = require("../call-metrics");
    const sent = [];
    const receiver = require("node:http").createServer(async (req, res) => {
        let wire = "";
        for await (const part of req) wire += part;
        sent.push(JSON.parse(wire));
        res.writeHead(200, { "x-wfz-calls": "1", "x-wfz-queue": "1" }).end();
    });
    await new Promise(resolve => receiver.listen(0, "127.0.0.1", resolve));
    let clock = Date.now(), monotonic = 0;
    t.mock.method(Date, "now", () => clock);
    t.mock.method(performance, "now", () => monotonic);
    const metrics = startCallMetrics({ enabled: true, queueDetails: true,
        endpoint: "http://127.0.0.1:" + receiver.address().port,
        token: require("node:crypto").randomBytes(32).toString("hex"), revision: 1, catalog: [] });
    t.after(() => { metrics.stop(); receiver.close(); });
    clock += 30000;
    await metrics.flush();
    const row = { _id: 'long-job', number: 1, jobclass: 'CheckpointJob', status: 'pending', attempts_made: 3 };
    const collection = {
        findOneAndUpdate: async () => {
            if (row.status !== 'pending') return null;
            row.status = 'running'; return structuredClone(row);
        },
        updateOne: async (_filter, update) => { Object.assign(row, structuredClone(update.$set)); return { matchedCount: 1 }; },
    };
    for (let generation = 0; generation < 3; generation++) {
        const { command } = worker(t, collection);
        command.jobTypes.CheckpointJob = class extends BaseQueueJob {
            async handle() {
                command.requestStop();
                assert.equal(QueueExecutionContext.drainSignal.aborted, true);
                monotonic += generation === 2 ? 3700000 : 7;
                if (generation === 2) {
                    clock += 3700000;
                    await metrics.flush();
                }
                return generation < 2 ? this.handoff() : undefined;
            }
        };
        await command.handle();
        assert.equal(row.status, generation < 2 ? 'pending' : 'finished');
        assert.equal(row.failed_attempts, 0);
        assert.equal(row.attempts_made, generation < 2 ? 3 : 4);
        if (generation === 1) {
            clock += 30000;
            await metrics.flush();
            assert.deepEqual(sent.at(-1).jobs[0].slice(0, 9), [2,2,0,0,0,0,0,2,0]);
        }
    }
    clock += 30000;
    await metrics.flush();
    const final = sent.at(-1);
    assert.deepEqual(final.jobs[0].slice(0, 9), [2,1,0,0,0,0,0,0,0]);
    assert.equal(final.jobs[0][10], 3700000000);
    assert.equal(final.jobs[0][26], 1);
    assert.ok(sent.at(-2).gaps > 0);
    assert.equal(row.handoff_count, 2);
    assert.deepEqual(row.handoffs.map(item => item.sequence), [1, 2]);
    assert.equal(row.handoffs[0].to.generation, row.handoffs[1].from.generation);
    assert.notEqual(row.handoffs[0].from.generation, row.handoffs[0].to.generation);
    assert.notEqual(row.handoffs[1].from.generation, row.handoffs[1].to.generation);
    assert.ok(row.handoffs.every(item => item.resumed_at >= item.requested_at));
    assert.deepEqual(row.executions.map(item => item.status), ['finished', 'handed_off', 'handed_off']);
});

test("capacity rejects invalid limits and pauses admission under CPU or memory pressure", t => {
    const { QueueWorkerCapacity } = require('../dist/Queue/QueueWorkerCapacity');
    for (const concurrency of [0, -1, 1.5, 33, Infinity]) assert.throws(() => QueueWorkerCapacity.validate({ concurrency }));
    assert.throws(() => QueueWorkerCapacity.validate({ maxMemoryMB: 0 }));
    assert.throws(() => QueueWorkerCapacity.validate({ maxLoadPerCpu: NaN }));
    t.mock.method(os, 'loadavg', () => [8, 8, 8]);
    t.mock.method(os, 'cpus', () => [{}, {}, {}, {}]);
    assert.equal(QueueWorkerCapacity.available({ maxLoadPerCpu: 1 }), false);
    assert.equal(QueueWorkerCapacity.available({ maxLoadPerCpu: 3 }), true);
    t.mock.method(process, 'memoryUsage', () => ({ rss: 256 * 1024 * 1024 }));
    assert.equal(QueueWorkerCapacity.available({ maxMemoryMB: 128 }), false);
    assert.equal(QueueWorkerCapacity.available({ maxMemoryMB: 512 }), true);
});
