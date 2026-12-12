const assert = require("node:assert/strict");
const test = require("node:test");
const { EventEmitter } = require("node:events");
const { Request, PublicDataCache, Router, Route, DBConnection, WebframezHooks } = require("../dist");
const { bindRequestSignal } = require("../dist/Router/Request");

test("memo deduplicates reads per request, forgets writes and retries failed reads", async () => {
    const a = new Request();
    const b = new Request();
    let calls = 0;
    const load = () => ++calls;
    const values = await Promise.all([a.memo("k", load), a.memo("k", load), b.memo("k", load)]);
    assert.deepEqual(values, [1, 1, 2]);
    assert.equal(await a.memo("k", load), 1);
    a.forget("k");
    assert.equal(await a.memo("k", load), 3);
    await assert.rejects(a.memo("error", () => { throw new Error("failed"); }), /failed/);
    assert.equal(await a.memo("error", load), 4);
    assert.equal(JSON.stringify(a).includes("memo"), false);
});

test("disconnect cancels new work while successful responses remove listeners without aborting", async () => {
    for (const complete of [true, false]) {
        const req = new Request();
        req.message = new EventEmitter();
        const res = new EventEmitter();
        bindRequestSignal(req, res);
        req.message.emit("close");
        assert.equal(req.signal.aborted, false);
        if (complete) res.emit("finish");
        res.emit("close");
        assert.equal(req.signal.aborted, !complete);
        if (!complete) await assert.rejects(req.memo("k", () => assert.fail()), { name: "AbortError" });
        assert.equal(req.message.listenerCount("aborted"), 0);
        assert.equal(res.listenerCount("close"), 0);
    }
});

test("explicit public cache bounds, expires and invalidates matching in-flight entries", async t => {
    const cache = new PublicDataCache(2);
    let now = 100;
    t.mock.method(Date, "now", () => now);
    const get = (key, load) => cache.get(key, { ttlMs: 20, tags: [key[0]] }, load);
    let rejectOld;
    const old = get("a0", () => new Promise((resolve, reject) => { rejectOld = reject; }));
    assert.equal(old, get("a0", assert.fail));
    assert.equal(await get("b0", () => 1), 1);
    assert.equal(cache.invalidateTag("a"), 1);
    await get("a0", () => 2);
    rejectOld(new Error("late rejection"));
    await assert.rejects(old, /late rejection/);
    assert.equal(await get("b0", assert.fail), 1);
    assert.equal(await get("a0", assert.fail), 2);
    await get("c0", () => 3);
    assert.equal(await get("b0", () => 4), 4);
    now += 20;
    assert.equal(await get("b0", () => 5), 5);
    assert.throws(() => new PublicDataCache(0), RangeError);
});

test("timings include driver calls per request, with no cross-request state", async t => {
    const events = [];
    t.after(WebframezHooks.on("http.request.end", event => events.push(event.context.attributes)));
    t.mock.method(DBConnection, "getConnection", async () => ({
        driver: { execute: async () => 1, handleQueryBuilder: async () => [] },
    }));
    Router.init({ basename: "", mode: "aws-lambda", routesFunction() {
        Route.get("/a", async req => {
            await Promise.all([req.memo("key", () => DBConnection.execute({})), req.memo("key", assert.fail)]);
            await DBConnection.runQuery({});
            return "a";
        });
        Route.get("/b", () => "b");
    } });
    await Promise.all(["/a", "/b"].map(rawPath => Router.handleRequest(null, null, {
        event: { rawPath, requestContext: { http: { method: "GET" } }, headers: {} },
    })));
    events.sort((a, b) => a["url.path"].localeCompare(b["url.path"]));
    assert.deepEqual(events.map(a => a["webframez.database.query_count"]), [2, 0]);
    for (const key of ["request.duration_ms", "route.match_ms", "middleware.duration_ms", "database.duration_ms"]) {
        assert.ok(events[0]["webframez." + key] >= 0);
    }
});
