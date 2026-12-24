const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { randomBytes } = require("node:crypto");
const { WebframezHooks } = require("../dist");
const { startCallMetrics } = require("../call-metrics");
const { bindQueueAttempt } = require("../dist/Hooks/QueueTiming");

test("queue details remain bounded, negotiate independently, replay immutable bytes and expose unsupported phases", async (t) => {
    let clock = 3000000;
    t.mock.method(Date, "now", () => clock);
    const sent = [];
    let accepting = true;
    const receiver = createServer(async (req, res) => {
        let wire = "";
        for await (const chunk of req) wire += chunk;
        assert.ok(Buffer.byteLength(wire) <= 16384);
        sent.push(wire);
        if (!accepting) return res.writeHead(503).end();
        res.writeHead(200, sent.length === 1 ? { "x-wfz-calls": "1" } : { "x-wfz-calls": "1", "x-wfz-queue": "1" }).end();
    });
    await new Promise((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const metrics = startCallMetrics({
        enabled: true,
        queueDetails: true,
        queueOnly: true,
        endpoint: "http://127.0.0.1:" + receiver.address().port,
        token: randomBytes(32).toString("hex"),
        revision: 1,
        catalog: Array.from({ length: 16 }, (_, i) => "queue.job:Fixture" + i),
    });
    t.after(() => {
        metrics.stop();
        receiver.close();
    });
    async function flush() {
        clock += 30000;
        await metrics.flush();
        return JSON.parse(sent.at(-1));
    }
    async function attempt(i, legacy = false) {
        const payload = { operationId: "private-id-" + i, attributes: { "webframez.queue.job": "Fixture" + i } };
        await WebframezHooks.emit("queue.job.start", payload);
        const done = legacy
            ? undefined
            : bindQueueAttempt(payload.operationId, { started_at: new Date(clock), created_at: new Date(clock - 100) });
        await WebframezHooks.emit("queue.job.end", payload);
        done?.("finished");
        done?.("failed");
    }
    await flush();
    await attempt(1);
    assert.equal((await flush()).jobs, undefined);
    for (let i = 0; i < 3000; i++) await attempt(i);
    require("../call-metrics").timeRegisteredApiCall("internal", "dispatch", () => 1);
    const full = await flush();
    assert.ok(full.rows.every(r => r[0] === 2 || r[0] >= 4));
    assert.equal(full.jobs.length, 17);
    assert.equal(full.jobs.find((r) => r[0] === 2)[1], 2984);
    assert.equal(
        full.jobs.reduce((n, r) => n + r[1], 0),
        3000,
    );
    assert.equal(
        full.jobs.reduce((n, r) => n + r[2], 0),
        0,
    );
    assert.equal(full.overflow, 2984);
    accepting = false;
    await attempt(1);
    await flush();
    assert.equal(sent.at(-1), sent.at(-2));
    accepting = true;
    const recovery = await flush();
    assert.equal(recovery.jobs, undefined);
    assert.equal(recovery.gaps, 1);
    assert.deepEqual((await flush()).jobs, []);
    await attempt(3, true);
    const legacy = await flush();
    assert.equal(legacy.jobs, undefined);
    assert.equal(legacy.rows.length, 1);
    assert.ok(!sent.join("").includes("Fixture"));
    assert.ok(!sent.join("").includes("private-id-"));
});

test("pressure negotiation, probe distribution and ambiguous concurrent settlement", async t => {
    const { QueueMonitor } = require("../dist");
    const { pressure } = require("../dist/Hooks/QueuePressure");
    const sent = [];
    let clock = 3000000;
    t.mock.method(Date, "now", () => clock);
    const receiver = createServer(async (req, res) => {
        let wire = "";
        for await (const part of req) wire += part;
        sent.push(JSON.parse(wire));
        res.writeHead(200, { "x-wfz-calls": "1", "x-wfz-queue": "1", "x-wfz-pressure": sent.length > 1 ? "1" : "0" }).end();
    });
    await new Promise(resolve => receiver.listen(0, "127.0.0.1", resolve));
    const metrics = startCallMetrics({ enabled: true, queueDetails: true, queueOnly: true, queuePressure: true,
        endpoint: "http://127.0.0.1:" + receiver.address().port, revision: 1, catalog: [], token: randomBytes(32).toString("hex") });
    t.after(() => { metrics.stop(); receiver.close(); });
    async function flush() {
        clock += 30000;
        await metrics.flush();
        return sent.at(-1);
    }
    await flush();
    assert.equal((await flush()).pressure, undefined);
    for (const key of ["skipped", "backedOff", "coalesced", "probeErrors", "limited", "recovered", "reviewRequired", "probeTimeouts"])
        QueueMonitor.count("Private", key);
    QueueMonitor.probed("Private", 1.25);
    QueueMonitor.settled({ jobclass: "Private" }, new Date(clock), "finished", false, true);
    pressure("blocked");
    const ops = await Promise.all(["a", "b"].map(async operationId => {
        await WebframezHooks.emit("queue.job.start", { operationId });
        const settle = bindQueueAttempt(operationId, {});
        await WebframezHooks.emit("queue.job.end", { operationId });
        return settle;
    }));
    ops[1]("rescheduled");
    ops[0]();
    ops[0]("finished");
    const batch = await flush();
    assert.equal(batch.jobs, undefined);
    assert.deepEqual(batch.pressure.slice(0, 14), [...Array(11).fill(1), 1250, 0, 1]);
    assert.deepEqual((await flush()).jobs, []);
    assert.doesNotMatch(JSON.stringify(sent), /Private/);
});
