const assert = require("node:assert/strict");
const test = require("node:test");
const { Router, Route, WebframezHooks } = require("../dist");
const { observeRequests } = require("../dist/Hooks/RequestTiming");

function invoke(rawPath, method = "GET") {
    return Router.handleRequest(null, null, {
        event: {
            rawPath, rawQueryString: "",
            requestContext: { http: { method, path: rawPath } },
            headers: method === "OPTIONS" ? { "access-control-request-method": "GET" } : {},
        },
    });
}

test("synchronous dispatch stays synchronous and mixed listeners remain ordered and isolated", async t => {
    const seen = [];
    const errors = [];
    t.mock.method(console, "error", (_, error) => errors.push(error.message));
    const name = "route.handler.end";
    const context = { operationId: "test" };
    t.after(() => WebframezHooks.clear());
    WebframezHooks.on(name, () => { seen.push("sync"); });
    assert.equal(WebframezHooks.dispatch(name, context), undefined);
    assert.deepEqual(seen, ["sync"]);
    WebframezHooks.on(name, () => { throw Error("sync"); });
    WebframezHooks.on(name, () => ({ then(resolve) { seen.push("thenable"); resolve(); } }));
    WebframezHooks.on(name, async () => { throw Error("async"); });
    WebframezHooks.on(name, async () => { await Promise.resolve(); seen.push("async"); });
    WebframezHooks.on(name, () => { seen.push("last"); });
    await WebframezHooks.emit(name, context);
    assert.deepEqual(seen, ["sync", "sync", "thenable", "async", "last"]);
    assert.deepEqual(errors, ["sync", "async"]);
});

test("direct timing counts terminal paths once without HTTP or route hook subscribers", async t => {
    const calls = [];
    observeRequests((layer, key, ms, failed) => calls.push([layer, key, failed]));
    t.after(() => observeRequests());
    Router.init({
        mode: "aws-lambda",
        basename: "",
        kernel: { middleware: { deny: (_, reject) => reject(403, { denied: true }) } },
        routesFunction() {
            Route.get("/items/:id", (req, res) => res.status(503).send("busy"));
            Route.get("/deny", () => "unexpected", { middleware: ["deny"] });
            Route.get("/ok", () => "ok");
        },
    });
    assert.equal((await invoke("/items/42")).statusCode, 503);
    assert.equal((await invoke("/missing")).statusCode, 404);
    assert.equal((await invoke("/deny")).statusCode, 403);
    assert.equal((await invoke("/ok", "OPTIONS")).statusCode, 200);
    assert.deepEqual(calls, [
        [1, "component", true], [0, "all", true],
        [0, "all", false], [0, "all", true], [0, "all", false],
    ]);
});

test("switching observers cannot attribute in-flight requests to the next collector", async t => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const calls = [];
    observeRequests(() => calls.push("old"));
    t.after(() => observeRequests());
    Router.init({
        mode: "aws-lambda",
        basename: "",
        routesFunction() {
            Route.get("/wait", async () => {
                entered.resolve();
                await release.promise;
                return "ok";
            });
        },
    });
    const first = invoke("/wait");
    await entered.promise;
    observeRequests(layer => calls.push(layer));
    release.resolve();
    await first;
    assert.deepEqual(calls, []);
    await invoke("/wait");
    assert.deepEqual(calls, [1, 0]);
});
