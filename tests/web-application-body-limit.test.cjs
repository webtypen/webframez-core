const assert = require("node:assert/strict");
const test = require("node:test");
const { Server } = require("node:http");
const { PassThrough } = require("node:stream");
const { Router, WebApplication } = require("../dist");

async function parse(bytes) {
    const req = new PassThrough();
    req.headers = { "content-type": "application/json" };
    const result = Router.parseRequestBody(req);
    req.end(Buffer.from(JSON.stringify("a".repeat(bytes - 2))));
    return result;
}

test("WebApplication forwards body limits and restores the default on a fresh boot", async t => {
    t.mock.method(Server.prototype, "listen", function () { return this; });
    for (const [options, expected] of [
        [{ maxRequestBodySizeBytes: 32 }, 32],
        [{ maxRequestBodySizeBytes: 0 }, 0],
        [{ maxRequestBodySizeBytes: null }, null],
        [{}, 10 * 1024 * 1024],
    ]) {
        const app = new WebApplication();
        try {
            app.boot({ ...options, routesFunction() {} });
            assert.equal(Router.maxRequestBodySizeBytes, expected);
            if (expected !== 0) {
                const size = expected ?? 64;
                assert.equal((await parse(size)).parsed.length, size - 2);
            }
            if (expected !== null) {
                await assert.rejects(parse(Math.max(2, expected + 1)), { statusCode: 413 });
            }
        } finally {
            await app.close();
        }
    }
});
