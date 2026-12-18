const http = require("node:http");
const assert = require("node:assert/strict");
const { Router, ApiScopeRegistry, ApiScope, ApiFunction } = require("../dist");
const { startCallMetrics } = require("../call-metrics");

class Invoke extends ApiFunction {
    key = "invoke";
    params = {};

    async handle() {
        return { status: "success" };
    }
}

class Scope extends ApiScope {
    key = "bench";
    apiBasePath = "/bench";
    functions = [Invoke];
}

async function main(mode) {
    const server = http.createServer((req, res) => {
        req.resume();
        res.writeHead(200, { "x-wfz-calls": "1" }).end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const endpoint = "http://127.0.0.1:" + server.address().port;
    if (mode === "down") server.close();
    const metrics = startCallMetrics({
        enabled: mode !== "off",
        endpoint,
        token: "a".repeat(64),
        catalog: ["api.function:bench.invoke"],
        revision: 1,
    });
    const network = process.argv[3] === "http";
    Router.init({
        mode: network ? "http" : "aws-lambda",
        basename: "",
        routesFunction() {
            ApiScopeRegistry.register({ kernel: { apiScopes: [Scope] }, modulesLoader: null });
        },
    });
    const app = http.createServer((req, res) => Router.handleRequest(req, res));
    if (network) await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
    const run = async () => {
        const path = "/bench/invoke";
        if (network) {
            const r = await fetch("http://127.0.0.1:" + app.address().port + path, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: "{}",
            });
            assert.equal(r.status, 200);
            return r.text();
        }
        const r = await Router.handleRequest(null, null, {
            event: {
                rawPath: path,
                headers: { "content-type": "application/json" },
                requestContext: { http: { method: "POST", path } },
                body: "{}",
            },
        });
        assert.equal(r.statusCode, 200);
    };
    for (let i = 0; i < 2000; i++) await run();
    const samples = [];
    const clock = Date.now;
    let offset = 0;
    Date.now = () => clock() + offset;
    const cpu = process.cpuUsage();
    const start = performance.now();
    for (let i = 0; i < 30000; i++) {
        if (i % 3000 === 0) {
            offset += 30000;
            void metrics?.flush();
        }
        if (i % 100 === 0) await new Promise(setImmediate);
        const t = performance.now();
        await run();
        samples.push(performance.now() - t);
    }
    const elapsed = performance.now() - start;
    const usage = process.cpuUsage(cpu);
    console.log(
        mode,
        Math.round((samples.length * 1000) / elapsed),
        samples.sort((a, b) => a - b)[28500].toFixed(4),
        ((usage.user + usage.system) / 1000).toFixed(0),
        (process.memoryUsage.rss() / 1048576).toFixed(1),
    );
    metrics?.stop();
    app.close();
    server.close();
}

main(process.argv[2]);
