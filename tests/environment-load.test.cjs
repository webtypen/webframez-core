const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { randomBytes, createHmac, createHash } = require("node:crypto");
const { Router, Route, DataActivity } = require("..");
const { startCallMetrics, setRequestEnvironment } = require("../call-metrics");

test("request-local scopes, completion attribution, transport negotiation and bounded tail", async (t) => {
    const key = randomBytes(32).toString("hex");
    const ref = (id) => createHmac("sha256", key).update(id).digest("hex").slice(0, 24);
    const sent = [];
    let clock = Date.now();
    t.mock.method(Date, "now", () => clock);
    const server = http.createServer(async (req, res) => {
        let body = "";
        for await (const part of req) body += part;
        assert.ok(body.length <= 16384);
        sent.push(JSON.parse(body));
        res.writeHead(200, { "x-wfz-calls": "1", "x-wfz-load": "1-" + createHash("sha256").update(key).digest("hex").slice(0, 16) }).end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const metrics = startCallMetrics({
        enabled: true,
        endpoint: "http://127.0.0.1:" + server.address().port,
        token: randomBytes(32).toString("hex"),
        catalog: ["http.request:all", "api.function:shop.invoke"],
        revision: 1,
        environmentLoad: { http: true, sockets: true, key },
    });
    t.after(() => metrics.stop());
    async function flush() {
        clock += 30000;
        await metrics.flush();
        return sent.at(-1);
    }
    assert.equal((await flush()).load, undefined);
    const a = "a".repeat(24),
        b = "b".repeat(24);
    Router.init({
        mode: "aws-lambda",
        basename: "",
        routesFunction() {
            for (const [path, id] of [
                ["/a", a],
                ["/b", b],
                ["/bad", "bad"],
                ["/conflict", a],
                ["/before", null],
            ]) {
                Route.get(path, async (req, res) => {
                    if (id) setRequestEnvironment(req, id);
                    if (path === "/conflict") setRequestEnvironment(req, b);
                    setRequestEnvironment({}, b);
                    await new Promise(setImmediate);
                    return DataActivity.withContext({ apiFunction: { scope: "shop", name: "invoke" } }, async () => {
                        await new Promise(setImmediate);
                        return res.status(path === "/a" ? 200 : 503).send("ok");
                    });
                });
            }
        },
    });
    const invoke = (rawPath) =>
        Router.handleRequest(null, null, {
            event: { rawPath, headers: { "x-env": "forged" }, requestContext: { http: { method: "GET", path: rawPath } } },
        });
    await Promise.all(["/a", "/a", "/b", "/bad", "/before", "/conflict"].map(invoke));
    await DataActivity.withContext({ apiFunction: { scope: "shop", name: "invoke" } }, async () => 1);
    const batch = await flush();
    const rows = new Map(batch.load.top);
    assert.deepEqual(rows.get(ref(a)).slice(0, 2), [2, 0]);
    assert.deepEqual(rows.get(ref(b)).slice(0, 2), [1, 1]);
    assert.equal(rows.get(ref(a))[3], 2);
    assert.deepEqual(batch.load.top.find(([id]) => id === ref(a))[2], [5, 2, 0]);
    assert.equal(batch.load.unknown[0], 3);
    assert.equal(batch.load.unknown[3], 4);
    assert.equal(
        batch.rows
            .find((r) => r[0] === 4)
            .slice(5)
            .reduce((a, b) => a + b),
        6,
    );
    Router.init({
        mode: "aws-lambda",
        basename: "",
        routesFunction() {
            Route.get("/ssr", async (req) => {
                setRequestEnvironment(req, a);
                await invoke("/inner");
                return "rendered";
            });
            Route.get("/inner", () => "ok");
        },
    });
    await invoke("/ssr");
    const nested = (await flush()).load;
    assert.equal(nested.unknown[0], 1);
    assert.equal(nested.top[0][1][0], 1);

    const peers = Array.from({ length: 3000 }, (_, i) => metrics.connectSocket(i.toString(16).padStart(24, "0")));
    peers.forEach((p, i) => p("flush", 1, i));
    const { load } = await flush();
    assert.equal(load.top.length, 8);
    assert.equal(load.other[6], 2992);
    assert.equal(load.other[8], 2992);
    assert.equal(load.other[9] + load.top.reduce((n, [, r]) => n + r[9], 0), 2999 * 1500);
    peers.forEach((p) => {
        p("close");
        p("close");
    });
    const after = await flush();
    assert.equal(after.load.other[6], 0);
    assert.ok(after.load.top.every(([, r]) => !r[6]));
    for (const value of [a, b, key, "forged", "shop", "/before"]) assert.ok(!JSON.stringify(sent).includes(value));
});

test("HTTP and socket detail negotiate independently and ignore a different installation", async (t) => {
    const key = randomBytes(32).toString("hex");
    const id = createHash("sha256").update(key).digest("hex").slice(0, 16);
    let clock = Date.now();
    t.mock.method(Date, "now", () => clock);
    let body, announced;
    const receiver = http.createServer(async (req, res) => {
        let wire = "";
        for await (const part of req) wire += part;
        body = JSON.parse(wire);
        res.writeHead(200, { "x-wfz-calls": "1", "x-wfz-load": "1-" + announced }).end();
    });
    await new Promise(resolve => receiver.listen(0, "127.0.0.1", resolve));
    t.after(() => receiver.close());
    for (const httpEnabled of [false, true]) {
        const sender = startCallMetrics({
            enabled: true, token: randomBytes(32).toString("hex"), revision: 1, catalog: [],
            endpoint: "http://127.0.0.1:" + receiver.address().port,
            environmentLoad: { key, http: httpEnabled, sockets: !httpEnabled },
        });
        try {
            assert.equal(!!sender.connectSocket, !httpEnabled);
            for (const [ack, expected] of [["different", undefined], [id, undefined], [id, httpEnabled ? 1 : 2]]) {
                announced = ack;
                clock += 30000;
                await sender.flush();
                assert.equal(body.load?.mask, expected);
            }
        } finally {
            sender.stop();
        }
    }
});
