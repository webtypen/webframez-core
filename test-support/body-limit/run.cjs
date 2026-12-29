"use strict";

const assert = require("node:assert/strict");
const { fork, execFile } = require("node:child_process");
const { once } = require("node:events");
const { mkdtempSync, rmSync, realpathSync } = require("node:fs");
const http = require("node:http");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { withApache } = require("./apache.cjs");

const root = realpathSync(process.argv[2]);
const MiB = 1024 * 1024;
const rssLimit = 1280;
const heapLimit = 640;
const timeout = 30000;
const host = "127.0.0.1";
const report = data => console.log(JSON.stringify(data));
const round = value => Math.round(value * 100) / 100;

function chat() {
    const content = Buffer.alloc(8 * MiB, 97).toString("base64");
    const attachments = [1, 2, 3].map(id => ({
        name: "fixture-" + id + ".txt", mimeType: "text/plain", dataUrl: "data:text/plain;base64," + content,
    }));
    return Buffer.from(JSON.stringify({ conversations: [{ title: "Test", messages: [{ role: "user", attachments }] }] }));
}

function json(bytes) {
    const value = Buffer.alloc(bytes, 32);
    value.write("{}");
    return value;
}

function request(port, path, body, options = {}) {
    const start = performance.now();
    const headers = body ? { "content-type": "application/json", ...options.headers } : {};
    if (body && !options.chunked) headers["content-length"] = body.length;
    return new Promise((resolve, reject) => {
        const req = http.request({ host, port, path, method: body ? "POST" : "GET", headers, agent: false }, res => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", chunk => { text += chunk; });
            res.once("error", reject);
            res.once("end", () => {
                let data;
                try { data = JSON.parse(text); } catch { data = null; }
                resolve({ status: res.statusCode, data, ms: performance.now() - start });
            });
        });
        req.setTimeout(15000, () => req.destroy(new Error("Fixture request timed out")));
        req.once("error", reject);
        if (options.gate) {
            req.write(body.subarray(0, 1024));
            options.gate.then(() => req.end(body.subarray(1024)));
        } else if (headers.Expect) {
            req.once("continue", () => req.end(body));
            req.flushHeaders();
        } else {
            if (body && options.chunked) req.write(body.subarray(0, body.length - 1));
            req.end(body && options.chunked ? body.subarray(-1) : body);
        }
    });
}

async function health(port, path = "/health") {
    const result = await request(port, path);
    assert.equal(result.status, 200);
    assert.equal(result.data.status, "ok");
    return result;
}

async function check(port, payload, expected, options) {
    const result = await request(port, "/import", payload, options);
    assert.equal(result.status, expected);
    if (expected === 200) assert.equal(result.data.bytes, payload.length);
    return result;
}

function samples(series) {
    const sorted = series.slice().sort((a, b) => a - b);
    assert.ok(sorted.length);
    const quantile = p => round(sorted[Math.ceil(sorted.length * p) - 1]);
    return { n: sorted.length, p50: quantile(.5), p95: quantile(.95), max: quantile(1) };
}

async function run(mode, name, test) {
    const directory = mkdtempSync(join(root, "fixture-"));
    const child = fork(join(__dirname, "server.cjs"), [mode], {
        cwd: root,
        execArgv: ["--max-old-space-size=" + heapLimit, "--expose-gc", "--permission", "--allow-fs-read=*", "--allow-fs-write=" + directory],
        env: { NODE_ENV: "test", STORAGE_DIR: directory },
        stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    let outcome;
    const exited = once(child, "exit");
    const finished = exited.then(([code, signal]) => { if (code !== 0) throw new Error(name + " failed: " + (outcome || signal || code)); });
    const abort = reason => {
        outcome = reason;
        child.kill("SIGKILL");
    };
    const watchdog = setTimeout(() => abort("deadline"), timeout);
    let reading = false;
    const guard = setInterval(() => {
        if (reading || child.exitCode !== null) return;
        reading = true;
        execFile("ps", ["-o", "rss=", "-p", String(child.pid)], (error, value) => {
            reading = false;
            if (!error && Number(value) / 1024 > rssLimit) abort("RSS limit");
        });
    }, 50);

    try {
        const [start] = await Promise.race([once(child, "message"), finished]);
        const metrics = await Promise.race([test(start.port, start.cap, directory), finished]);
        const memory = once(child, "message");
        child.send("close");
        const [end] = await Promise.race([memory, finished]);
        await finished;
        report({ name, mode, cap: start.cap, ...metrics,
            baselineMiB: round(start.rss / MiB), peakMiB: round(end.peak / MiB), deltaMiB: round((end.peak - start.rss) / MiB) });
        assert.ok(end.peak <= rssLimit * MiB, "RSS threshold exceeded");
    } finally {
        clearTimeout(watchdog);
        clearInterval(guard);
        if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
        await exited;
        rmSync(directory, { recursive: true, force: true });
    }
}

async function load(port, count) {
    const body = chat();
    assert.ok(body.length > 30 * MiB && body.length < 64 * MiB);
    const baseline = [];
    for (let i = 0; i < 40; i++) baseline.push((await health(port)).ms);
    // Send only a prefix until the server confirms all requests are in the parser.
    const { promise: gate, resolve: release } = Promise.withResolvers();
    const batch = Promise.all(Array.from({ length: count }, () => check(port, body, 200, { gate })));
    const deadline = Date.now() + 2000;
    while ((await health(port)).data.arrived !== count) {
        assert.ok(Date.now() < deadline, "Not all upload requests reached the listener");
        await delay(5);
    }
    const started = performance.now();
    release();
    const probes = [];
    let pending = 0;
    const timer = setInterval(() => {
        if (pending >= 4) return;
        pending++;
        probes.push(health(port).finally(() => pending--));
    }, 5);
    let uploads;
    try {
        uploads = await batch;
    } finally {
        clearInterval(timer);
    }
    const durationMs = round(performance.now() - started);
    for (const result of uploads) {
        assert.deepEqual(result.data.attachments, Array(3).fill(Math.ceil(8 * MiB / 3) * 4 + "data:text/plain;base64,".length));
    }
    const during = (await Promise.all(probes)).map(result => result.ms);
    assert.equal((await health(port)).data.accepted, count);
    return { count, bytes: body.length, durationMs, uploadMs: samples(uploads.map(result => result.ms)),
        baselineMs: samples(baseline), healthMs: samples(during) };
}

async function boundaries(port, cap) {
    await check(port, json(cap), 200);
    await check(port, json(cap + 1), 413);
    assert.equal((await health(port)).data.accepted, 1);
    return { atLimit: 200, overLimit: 413 };
}

async function multipart(port, cap) {
    const prefix = Buffer.from('--fixture\r\nContent-Disposition: form-data; name="file"; filename="sample.bin"\r\nContent-Type: application/octet-stream\r\n\r\n');
    const suffix = Buffer.from("\r\n--fixture--\r\n");
    const size = cap + 1;
    const body = Buffer.alloc(prefix.length + size + suffix.length, 97);
    prefix.copy(body);
    suffix.copy(body, prefix.length + size);
    const result = await request(port, "/multipart", body, {
        headers: { "content-type": "multipart/form-data; boundary=fixture", "x-fixture-bytes": size },
    });
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, { uploaded: true, bytes: size });
    return { fileBytes: size, httpBytes: body.length, multipartStatus: result.status };
}

async function aborted(port, cap) {
    const req = http.request({ host, port, path: "/import", method: "POST", agent: false,
        headers: { "content-type": "application/json", "content-length": cap } });
    req.on("error", err => { if (err.code !== "ECONNRESET") throw err; });
    req.write(Buffer.alloc(2 * MiB, 32));
    while (!(await health(port)).data.arrived) await delay(5);
    req.destroy();
    await delay(50);
    const state = (await health(port)).data;
    assert.equal(state.accepted, 0);
    await check(port, json(1024), 200);
    return { acceptedAfterAbort: state.accepted, followingRequest: 200 };
}

async function proxy(port, cap, directory) {
    const body = chat();
    return withApache(directory, port, proxyPort => health(proxyPort, "/cap-64/health"), async proxyPort => {
        const plain = await request(proxyPort, "/default/import", body);
        assert.ok([200, 413].includes(plain.status));
        const before = (await health(port)).data;
        const limited = await request(proxyPort, "/cap-32/import", body, { headers: { Expect: "100-continue" } });
        assert.equal(limited.status, 413);
        const after = (await health(port)).data;
        assert.deepEqual(after, before);
        const chunked = await request(proxyPort, "/cap-32/import", json(512), { chunked: true });
        assert.equal(chunked.status, 411);
        const allowed = await request(proxyPort, "/cap-64/import", body);
        assert.equal(allowed.status, 200);
        assert.equal(allowed.data.bytes, body.length);
        return { bytes: body.length, apacheLimitOnly: plain.status, proxy32: limited.status,
            proxy64: allowed.status, chunked: chunked.status, forwardedOnDenial: after.arrived - before.arrived };
    });
}

async function main() {
    report({ node: process.version, heapLimitMiB: heapLimit, rssStopMiB: rssLimit, deadlineMs: timeout });
    await run("boot", "multipart", multipart);
    await run("boot", "aborted", aborted);
    const rounds = process.argv.includes("--repeat") ? 3 : 1;
    for (let round = 1; round <= rounds; round++) {
        for (const count of [1, 4, 8]) {
            await run("boot", "parallel-" + count, async port => ({ round, ...await load(port, count) }));
        }
    }
    await run("boot", "overflow", async (port, cap) => {
        const result = await check(port, json(cap + 1), 413, { chunked: true });
        assert.equal((await health(port)).data.accepted, 0);
        return { chunkedStatus: result.status, ms: round(result.ms) };
    });
    for (const mode of ["boot", "default", "newcrm", "sls"]) await run(mode, "boundary-" + mode, boundaries);
    if (process.argv.includes("--apache")) await run("boot", "apache", proxy);
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
