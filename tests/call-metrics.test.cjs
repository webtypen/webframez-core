const assert = require("node:assert/strict");
const test = require("node:test");
const http = require("node:http");
const { Router, ApiScopeRegistry, ApiScope, ApiFunction, WebframezHooks, DBConnection } = require("../dist");
const { startCallMetrics, refineApiCall } = require("../call-metrics");

test("registered keys, bounded loss, retry, privacy and terminal deduplication", async (t) => {
    let clock = Date.now();
    t.mock.method(Date, "now", () => clock);
    const bodies = [];
    let available = false;
    const server = http.createServer(async (req, res) => {
        let body = "";
        for await (const part of req) body += part;
        bodies.push(body);
        if (available) res.setHeader("x-wfz-calls", "1");
        res.end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const options = {
        enabled: true,
        endpoint: "http://127.0.0.1:" + server.address().port,
        token: "a".repeat(64),
        catalog: ["api.function:one.set_data.orders", "api.function:two.set_data.orders", "api.function:one.set_data.items"],
        revision: 1,
    };
    assert.equal(startCallMetrics({}), undefined);
    assert.equal(startCallMetrics({ ...options, existingCallMetricsEnabled: true }), undefined);
    const metrics = startCallMetrics(options);
    t.after(() => metrics.stop());
    assert.throws(() => startCallMetrics(options));
    t.mock.method(DBConnection, "getConnection", async () => ({ driver: { execute: async () => 1 } }));
    let kind = "orders";

    class Save extends ApiFunction {
        key = "set_data";
        params = {};
        async handle() {
            refineApiCall(kind);
            refineApiCall("ignored");
            await DBConnection.execute({ secret: "private" });
            return { status: "success" };
        }
    }
    const scopes = ["one", "two"].map(
        (key) =>
            class extends ApiScope {
                key = key;
                apiBasePath = "/" + key;
                functions = [Save];
                async middleware() {
                    return {};
                }
            },
    );
    Router.init({
        mode: "aws-lambda",
        basename: "",
        routesFunction() {
            ApiScopeRegistry.register({ kernel: { apiScopes: scopes }, modulesLoader: null });
        },
    });
    for (const rawPath of ["/one/set_data", "/two/set_data", "/one/set_data"]) {
        const response = await Router.handleRequest(null, null, {
            event: {
                rawPath,
                headers: { "content-type": "application/json" },
                requestContext: { http: { method: "POST", path: rawPath } },
                body: '{"name":"private"}',
            },
        });
        assert.equal(response.statusCode, 200);
        if (rawPath.startsWith("/two")) kind = "items";
    }
    for (let i = 0; i < 5000; i++)
        await WebframezHooks.emit("queue.job.start", { operationId: String(i), attributes: { "webframez.queue.job": "private" + i } });
    for (const phase of ["error", "end"]) await WebframezHooks.emit("queue.job." + phase, { operationId: "0" });
    assert.equal(bodies.length, 0);
    for (let i = 0; i < 12; i++) {
        clock += 30000;
        await metrics.flush();
    }
    assert.equal(bodies.length, 24);
    assert.equal(bodies[0], bodies[1]);
    assert.ok(!bodies[0].includes("private"));
    const rows = JSON.parse(bodies[0]).rows;
    assert.deepEqual(rows.map((r) => r[0]).sort(), [0, 1, 2, 4, 5, 6]);
    assert.equal(rows.find((r) => r[0] === 0)[4], 3);
    assert.equal(rows.find((r) => r[0] === 2)[1], 1);
    available = true;
    clock += 30000;
    await metrics.flush();
    assert.equal(bodies.length, 25);
    const last = JSON.parse(bodies.at(-1));
    assert.equal(last.gaps, 12);
    assert.equal(last.drops, 914);
    metrics.stop();
    assert.equal(WebframezHooks.hasListeners("queue.job.start"), false);
});
