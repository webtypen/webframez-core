const test = require("node:test");
const assert = require("node:assert/strict");
const moment = require("moment-timezone");
const { BaseQueueJob, Config, DBConnection, ErrorHandler, QueueMonitor } = require("../dist");
const { QueueWorkerCommand } = require("../dist/Commands/QueueWorkerCommand");

function scheduler(t, job, automation) {
    const saved = Config.configs;
    Config.configs = { queue: { monitoring: true } };
    t.after(() => { Config.configs = saved; });
    const writes = [], errors = [];
    const jobs = { findOne: async () => null, insertOne: async row => writes.push(row) };
    t.mock.method(DBConnection, "documentStore", () => ({ collection: () => jobs }));
    t.mock.method(DBConnection, "objectId", async key => key);
    t.mock.method(ErrorHandler, "report", async error => errors.push(error));
    const worker = new QueueWorkerCommand();
    worker.workerKey = "background";
    worker.jobTypes[job.name] = job;
    worker.updateWorkerStatus = () => {};
    worker.workerConfig = { timezone: "UTC", automation: automation.map(entry => ({
        jobclass: job.name, executions: [["every_x_secs", 10, { catchUp: "latest" }]], ...entry,
    })) };
    const start = Date.UTC(2026, 9, 25);
    async function tick(seconds) {
        const at = moment.utc(start + 1000 * seconds);
        const entries = worker.checkWorkerAutomation(at.clone().subtract(1, "second"), at);
        for (const entry of entries) await worker.dispatchAutomation({}, entry);
    }
    return { worker, tick, writes, errors, start };
}

test("explicit probe wins, inherited static probes retain class and effective context, normal jobs still run", async t => {
    const contexts = [];
    class Parent extends BaseQueueJob {
        static async shouldDispatch(context) { contexts.push([this, context]); return false; }
    }
    class ScopedScan extends Parent {}
    const { tick, worker, writes, start } = scheduler(t, ScopedScan, [
        { identifier: "class", payload: { a: 1 }, executions: [["every_x_secs", 10, { payload: { b: 2 } }]] },
        { identifier: "local", shouldDispatch() { return this.identifier === "local"; } },
    ]);
    await tick(0);
    assert.equal(contexts.length, 1);
    const [owner, context] = contexts[0];
    assert.equal(owner, ScopedScan);
    assert.deepEqual(context.payload, { a: 1, b: 2 });
    assert.equal(context.identifier, "class");
    assert.equal(+context.scheduledAt, start);
    assert.equal(context.signal.aborted, false);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].automation_execution.identifier, "local");
    assert.ok(!JSON.stringify(writes).includes("shouldDispatch"));
    worker.jobTypes.ScopedScan = class extends BaseQueueJob {};
    await tick(10);
    assert.equal(writes.length, 3);
});

test("backoff is isolated per entry, capped and reset by work, due hints and errors", async t => {
    const calls = [], others = [];
    class Adaptive extends BaseQueueJob {}
    const { tick, writes, errors, start } = scheduler(t, Adaptive, [
        { identifier: "a", idleBackoff: { multiplier: 2, maxSeconds: 40 }, shouldDispatch(context) {
            const sec = (+context.scheduledAt - start) / 1000;
            calls.push(sec);
            if (sec === 100) {
                context.setNextDueAt(new Date(start + 130000));
                context.setNextDueAt(new Date(start + 110000));
            }
            if (sec === 140) throw new Error("offline");
            return sec === 110 || sec === 150;
        } },
        { identifier: "b", shouldDispatch(context) { others.push(context.identifier); return false; } },
    ]);
    for (let s = 0; s <= 150; s += 10) await tick(s);
    assert.deepEqual(calls, [0, 20, 60, 100, 110, 120, 140, 150]);
    assert.equal(others.length, 16);
    assert.equal(errors.length, 1);
    assert.equal(writes.length, 3);
    assert.equal(QueueMonitor.snapshot().Adaptive.backedOff, 8);
    assert.equal(QueueMonitor.snapshot().Adaptive.probeErrors, 1);
    assert.equal(QueueMonitor.snapshot().Adaptive.skipped, 21);
});

test("an off-grid deadline resumes at the first normal tick, even after long idle or a restart", async t => {
    class Later extends BaseQueueJob {}
    const calls = [];
    const { tick, worker, start } = scheduler(t, Later, [{
        executions: [["every_x_mins", 2]], idleBackoff: { multiplier: 2, maxSeconds: 900 },
        shouldDispatch({ scheduledAt, setNextDueAt }) {
            calls.push((+scheduledAt - start) / 1000);
            setNextDueAt(new Date(start + 365000));
            return false;
        },
    }]);
    for (let s = 0; s <= 600; s += 120) await tick(s);
    assert.deepEqual(calls, [0, 240, 480, 600]);
    const fresh = new QueueWorkerCommand();
    fresh.workerConfig = worker.workerConfig;
    fresh.jobTypes = worker.jobTypes;
    const at = moment.utc(start + 120000);
    const [entry] = fresh.checkWorkerAutomation(at.clone().subtract(1, "second"), at);
    await fresh.dispatchAutomation({}, entry);
    assert.equal(calls.at(-1), 120);
});

test("timeout aborts the probe, falls back once and ignores late completion", { timeout: 1500 }, async t => {
    let finish, signal;
    class Slow extends BaseQueueJob {
        static shouldDispatch(context) {
            signal = context.signal;
            return new Promise(resolve => { finish = resolve; });
        }
    }
    const { tick, writes, errors, worker } = scheduler(t, Slow, [{ probeTimeoutMs: 20, idleBackoff: { multiplier: 2, maxSeconds: 60 } }]);
    await tick(0);
    assert.equal(signal.aborted, true);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /timed out/i);
    assert.equal(writes.length, 1);
    finish(false);
    await new Promise(resolve => setImmediate(resolve));
    worker.workerConfig.automation[0].shouldDispatch = () => true;
    await tick(10);
    assert.equal(writes.length, 2);
    const metrics = QueueMonitor.snapshot().Slow;
    assert.equal(metrics.probeErrors, 1);
    assert.equal(metrics.probes, 2);
    assert.equal(metrics.probeTimeouts, 1);
    assert.ok(metrics.probeP95Ms >= 10);
});

test("drain interrupts even an uncooperative probe without reporting an error or creating a job", { timeout: 1000 }, async t => {
    class Stuck extends BaseQueueJob {}
    let signal;
    const { worker, tick, writes, errors } = scheduler(t, Stuck, [{ shouldDispatch: context => {
        signal = context.signal;
        return new Promise(() => {});
    } }]);
    const running = tick(0);
    await new Promise(resolve => setImmediate(resolve));
    worker.requestStop();
    await running;
    assert.equal(signal.aborted, true);
    assert.equal(writes.length, 0);
    assert.equal(errors.length, 0);
});

test("sub-minute probes run first without changing the order of ordinary automations or accumulating probe time", async t => {
    class Clock extends BaseQueueJob {}
    const { worker, start } = scheduler(t, Clock, [
        { identifier: "slow", executions: [["every_x_mins", 1]], probeTimeoutMs: 2000 },
        { identifier: "other" },
        { identifier: "fast", probeTimeoutMs: 1000 },
    ]);
    const times = [];
    let now = start;
    t.mock.method(Date, "now", () => now);
    t.mock.method(DBConnection, "getConnection", async () => ({}));
    worker.dispatchAutomation = async (_, entry) => {
        times.push(entry._execution.identifier);
        if (entry.identifier === "slow") now += 1800;
    };
    let wait;
    worker.wait = async ms => { wait = ms; worker.requestStop(); };
    await worker.runAutomation();
    assert.deepEqual(times, ["fast", "slow", "other"]);
    assert.equal(wait, 3200);
});

test("reject malformed timeout and backoff settings before starting the scheduler", async t => {
    class Settings extends BaseQueueJob {}
    const { worker } = scheduler(t, Settings, [{}]);
    t.mock.method(DBConnection, "getConnection", async () => ({}));
    worker.runAutomation = async () => assert.fail("invalid options should prevent startup");
    for (const probeTimeoutMs of [null, 0, -1, 1.2, Infinity, 2147483648]) {
        worker.workerConfig.automation = [{ jobclass: "Settings", probeTimeoutMs }];
        await assert.rejects(worker.run(), /probeTimeoutMs/);
    }
    for (const idleBackoff of [null, {}, { multiplier: 1, maxSeconds: 100 }, { multiplier: 2, maxSeconds: 0 },
        { multiplier: Infinity, maxSeconds: 30 }, { multiplier: 2, maxSeconds: 5.5 }]) {
        worker.workerConfig.automation = [{ jobclass: "Settings", idleBackoff }];
        await assert.rejects(worker.run(), /idleBackoff/);
    }
});

test("calendar schedules ignore interval backoff and failed checks never suppress the next occurrence", async t => {
    class Calendar extends BaseQueueJob {}
    let calls = 0;
    const { tick, writes, errors } = scheduler(t, Calendar, [{
        executions: [["daily", "00:00"]], idleBackoff: { multiplier: 4, maxSeconds: 864000 },
        shouldDispatch() { calls++; if (calls === 2) throw Error("offline"); return false; },
    }]);
    for (let day = 0; day < 3; day++) await tick(day * 86400);
    assert.equal(calls, 3);
    assert.equal(writes.length, 1);
    assert.equal(errors.length, 1);
});

test("package types support old schedules, optional static probes and typed overrides", () => {
    const ts = require("typescript");
    const file = require("node:path").resolve(__dirname, "../test-support/queue-automation-compatibility.ts");
    const program = ts.createProgram([file], {
        noEmit: true, strict: true, esModuleInterop: true, skipLibCheck: true, target: ts.ScriptTarget.ES2019,
        module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.NodeJs,
    });
    const diagnostics = ts.getPreEmitDiagnostics(program);
    assert.deepEqual(diagnostics.map(row => ts.flattenDiagnosticMessageText(row.messageText, "\n")), []);
});
