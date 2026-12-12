const assert = require("node:assert/strict");
const test = require("node:test");
const { LambdaApplication, Route, Router, WebframezHooks } = require("../dist");

function event(rawPath, method = "GET", headers = {}) {
    return { rawPath, requestContext: { http: { method } }, headers };
}

function invoke(...args) {
    return Router.handleRequest(null, null, { event: event(...args) });
}

test("Lambda returns the explicitly sent payload, status and response headers", async () => {
    const result = await new LambdaApplication().boot(event("/status"), {}, {
        basename: "",
        routesFunction() {
            Route.get("/status", (_req, res) => res.status(201).header("X-Test", "ok").send({ ok: true }));
        },
    });
    assert.deepEqual(result, {
        statusCode: 201,
        headers: { "X-Test": "ok", "content-type": "application/json" },
        body: '{"ok":true}',
    });
});

test("Lambda distinguishes native strings, JSON, buffers and bodyless responses", async () => {
    Router.init({ basename: "", mode: "aws-lambda", routesFunction() {
        Route.get("/direct", () => ({ value: 42 }));
        Route.get("/plain", (_req, res) => { res.send("plain"); });
        Route.get("/encoded", (_req, res) => res.header("Content-Type", "application/json").send('{"value":42}'));
        Route.get("/null", (_req, res) => res.send(null));
        Route.get("/buffer", (_req, res) => res.send(Buffer.from([0, 255])));
        Route.get("/empty", (_req, res) => res.status(204).end());
        Route.head("/head", (_req, res) => res.send("ignored"));
    } });

    assert.equal((await invoke("/direct")).body, '{"value":42}');
    assert.equal((await invoke("/plain", "GET", { "content-type": "application/json" })).body, "plain");
    const encoded = await invoke("/encoded");
    assert.equal(encoded.body, '{"value":42}');
    assert.deepEqual(encoded.headers, { "Content-Type": "application/json" });
    assert.equal((await invoke("/null")).body, "null");
    const binary = await invoke("/buffer");
    assert.equal(binary.isBase64Encoded, true);
    assert.equal(binary.body, "AP8=");
    assert.equal((await invoke("/empty")).body, "");
    assert.equal((await invoke("/head", "HEAD")).body, "");
});

test("error hooks expose the status returned by middleware and handlers", async (t) => {
    t.mock.method(console, "error", () => {});
    const statuses = [];
    for (const name of ["http.request.error", "route.handler.error"]) {
        t.after(WebframezHooks.on(name, (entry) => statuses.push([entry.type, entry.context.attributes["http.response.status_code"]])));
    }
    Router.init({
        basename: "",
        mode: "aws-lambda",
        kernel: { middleware: {
            denied: (_next, reject) => reject(401, { message: "denied" }),
            restricted: (_next, reject, _req, res) => { res.status(403); reject("restricted"); },
        } },
        routesFunction() {
            Route.get("/denied", () => "skipped", { middleware: ["denied"] });
            Route.get("/restricted", () => "skipped", { middleware: ["restricted"] });
            Route.get("/invalid", () => { throw Object.assign(new Error("invalid"), { statusCode: 422 }); });
        },
    });
    assert.equal((await invoke("/denied")).statusCode, 401);
    assert.equal((await invoke("/restricted")).statusCode, 403);
    const result = await invoke("/invalid", "GET", { "content-type": "application/json" });
    assert.equal(result.statusCode, 422);
    assert.deepEqual(JSON.parse(result.body), { status: "error", message: "invalid" });
    assert.deepEqual(statuses, [
        ["http.request.error", 401],
        ["http.request.error", 403],
        ["route.handler.error", 422],
        ["http.request.error", 422],
    ]);
});
