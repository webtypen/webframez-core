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

test("the parser drains a rejected upload without concatenating or parsing the accepted prefix", async t => {
    t.mock.method(Server.prototype, "listen", function () { return this; });
    const body = '{"proof":"accepted prefix"}';
    const app = new WebApplication();
    t.after(() => app.close());
    app.boot({ maxRequestBodySizeBytes: Buffer.byteLength(body), routesFunction() {} });

    const req = new PassThrough();
    req.headers = { "content-type": "application/json" };
    const concat = t.mock.method(Buffer, "concat");
    const parse = t.mock.method(JSON, "parse");
    const rejected = assert.rejects(Router.parseRequestBody(req), { statusCode: 413 });
    const drained = new Promise(resolve => req.once("end", resolve));
    req.write(body);
    req.write("!");
    await rejected;
    req.end("more rejected bytes");
    await drained;
    assert.equal(concat.mock.calls.some(call => call.arguments[0]?.[0]?.toString() === body), false);
    assert.equal(parse.mock.calls.some(call => call.arguments[0] === body), false);
});
