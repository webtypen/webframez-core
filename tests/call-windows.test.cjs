const assert = require("node:assert/strict");
const test = require("node:test");
const http = require("node:http");
const root = process.env.CALL_WINDOW_PACKAGE || "..";
const { startCallMetrics } = require(root + "/call-metrics");
const { WebframezHooks, DataActivity, Router, Route } = require(root);

const period = 30000;

async function fixture(t, receive) {
    let clock = 100 * period;
    t.mock.method(Date, "now", () => clock);
    const sent = [];
    const server = http.createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        sent.push(JSON.parse(body));
        if (receive && !(await receive(body, sent.length))) return res.end();
        res.writeHead(200, { "x-wfz-calls": "1" }).end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const metrics = startCallMetrics({
        enabled: true,
        endpoint: "http://127.0.0.1:" + server.address().port,
        token: "a".repeat(64),
        catalog: [],
        revision: 1,
    });
    t.after(() => {
        metrics.stop();
        server.close();
    });
    return {
        sent,
        flush: metrics.flush,
        at(slot, delta = 0) {
            clock = slot * period + delta;
        },
    };
}

async function job() {
    await WebframezHooks.emit("queue.job.start", { operationId: "job" });
    await WebframezHooks.emit("queue.job.end", { operationId: "job" });
}

function summary(sent) {
    return sent.map((b) => [b.slot, b.rows.reduce((n, r) => n + r.slice(5).reduce((a, c) => a + c, 0), 0), b.gaps, b.drops, b.overflow]);
}

test("late timer keeps adjacent completions in separate UTC windows", async (t) => {
    const { at, sent, flush } = await fixture(t);
    at(101, -1);
    await job();
    at(101);
    await job();
    at(101, 2);
    await flush();
    at(102);
    await flush();
    assert.deepEqual(summary(sent), [
        [100, 1, 0, 0, 1],
        [101, 1, 0, 0, 1],
    ]);
});

test("skipped ticks count evictions, never relabel old rows, and handle clock rollback", async (t) => {
    const { at, sent, flush } = await fixture(t);
    await job();
    at(101);
    await job();
    at(104);
    await job();
    await flush();
    at(103);
    await job();
    at(105);
    await flush();
    at(100000);
    await flush();
    assert.deepEqual(summary(sent), [
        [103, 0, 3, 2, 0],
        [104, 1, 0, 1, 1],
        [99999, 0, 99894, 0, 0],
    ]);
});

test("an outstanding ACK freezes retry bytes and coalesces flushes", async (t) => {
    const received = Promise.withResolvers();
    const release = Promise.withResolvers();
    const stored = new Map();
    const { at, sent, flush } = await fixture(t, async (body, n) => {
        const slot = JSON.parse(body).slot;
        if (!stored.has(slot)) stored.set(slot, body);
        if (n === 1) {
            received.resolve();
            await release.promise;
            return false;
        }
        return stored.get(slot) === body;
    });
    await job();
    at(101);
    const sending = flush();
    await received.promise;
    await job();
    at(102);
    await job();
    for (let i = 0; i < 100; i++) void flush();
    release.resolve();
    await sending;
    at(103);
    await flush();
    assert.deepEqual(summary(sent), [
        [100, 1, 0, 0, 1],
        [100, 1, 0, 0, 1],
        [101, 1, 0, 0, 1],
        [102, 1, 0, 0, 1],
    ]);
    assert.equal(stored.size, 3);
});

test("only HTTP receives DB totals and long operations use completion time", async (t) => {
    const { at, sent, flush } = await fixture(t);
    const { DBConnection } = require(root);
    t.mock.method(DBConnection, "getConnection", async () => ({ driver: { execute: async () => 1 } }));
    Router.init({
        mode: "aws-lambda",
        basename: "",
        routesFunction() {
            Route.get("/clock", () =>
                DataActivity.withContext({ apiFunction: { scope: "shop", name: "invoke" } }, async () => {
                    await DBConnection.execute({});
                    at(101);
                    return "ok";
                }),
            );
        },
    });
    at(101, -1);
    const result = await Router.handleRequest(null, null, {
        event: { rawPath: "/clock", headers: {}, requestContext: { http: { method: "GET", path: "/clock" } } },
    });
    assert.equal(result.statusCode, 200);
    await flush();
    at(102);
    await flush();
    assert.deepEqual(summary(sent), [
        [100, 0, 0, 0, 0],
        [101, 3, 0, 0, 3],
    ]);
    assert.deepEqual(
        sent[1].rows.map((r) => [r[0], r[4]]),
        [
            [0, 1],
            [1, 0],
            [3, 0],
        ],
    );
});

test("failed in-flight delivery and evicted windows carry loss once through recovery", async (t) => {
    const received = Promise.withResolvers();
    const release = Promise.withResolvers();
    const { at, sent, flush } = await fixture(t, async (_, n) => {
        if (n === 1) {
            received.resolve();
            await release.promise;
        }
        return n > 2;
    });
    await job();
    at(101);
    const sending = flush();
    await received.promise;
    for (let i = 101; i <= 110; i++) {
        at(i);
        await job();
        void flush();
    }
    release.resolve();
    await sending;
    at(111);
    await flush();
    assert.deepEqual(summary(sent), [
        [100, 1, 0, 0, 1],
        [100, 1, 0, 0, 1],
        [109, 1, 9, 9, 1],
        [110, 1, 0, 0, 1],
    ]);
});
