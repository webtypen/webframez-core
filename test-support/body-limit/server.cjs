"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { stat } = require("node:fs/promises");
const { createRequire } = require("node:module");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const load = createRequire(join(process.cwd(), "package.json"));
const entry = load.resolve("@webtypen/webframez-core");
assert.ok(entry.startsWith(join(process.cwd(), "node_modules", "@webtypen", "webframez-core", "dist") + "/"));
const { Route, Router, WebApplication, Storage } = load("@webtypen/webframez-core");
const MiB = 1024 * 1024;
const mode = process.argv[2];
const caps = { sls: Math.ceil(20 * MiB / 3) * 4 + 65536, newcrm: 64 * MiB };
const app = new WebApplication();
let accepted = 0;
let arrived = 0;

function routesFunction() {
    Route.get("/health", (_req, res) => res.send({ status: "ok", accepted, arrived }));

    Route.post("/import", (req, res) => {
        accepted++;
        const files = req.body.conversations?.[0]?.messages?.[0]?.attachments || [];
        return res.send({ bytes: req.bodyPlain.length, attachments: files.map(file => file.dataUrl.length) });
    });

    Route.post("/multipart", async (req, res) => {
        assert.deepEqual(req.body, {});
        const filename = "sample.bin";
        const uploaded = await Storage.upload(req, { storagePath: "fixture", storageFilename: filename });
        const file = join(process.env.STORAGE_DIR, "fixture", filename);
        let size;
        // The local driver resolves on Busboy finish. Check flushed bytes independently.
        for (let i = 0; i < 50; i++) {
            size = (await stat(file)).size;
            if (size === Number(req.headers["x-fixture-bytes"])) break;
            await delay(10);
        }
        accepted++;
        return res.send({ uploaded, bytes: size });
    });
}

async function start() {
    const server = app.boot({
        port: 0,
        routesFunction,
        modules: [],
        jobs: [],
        config: { storage: { defaultDisk: "fixture", disks: { fixture: { driver: "local" } } } },
        ...(mode === "boot" ? { maxRequestBodySizeBytes: 64 * MiB } : {}),
        extensions: [{
            attach({ server }) {
                // Core only exposes a port. Retain the real HTTP listener and restrict its bind address.
                const listen = server.listen;
                server.listen = (port, ready) => listen.call(server, port, "127.0.0.1", ready);
                server.prependListener("request", req => { if (req.method === "POST") arrived++; });
                server.requestTimeout = 15000;
                server.maxConnections = 20;
            },
            close() {},
        }],
    });

    // Only the two legacy consumer simulations set a post-boot override.
    if (Object.hasOwn(caps, mode)) Router.maxRequestBodySizeBytes = caps[mode];
    await once(server, "listening");
    assert.equal(server.address().address, "127.0.0.1");
    assert.equal(Router.maxRequestBodySizeBytes, caps[mode] ?? (mode === "boot" ? 64 : 10) * MiB);
    global.gc();
    process.send({ port: server.address().port, cap: Router.maxRequestBodySizeBytes, rss: process.memoryUsage().rss });
    process.once("message", async () => {
        await app.close();
        process.send({ peak: process.resourceUsage().maxRSS * 1024, rss: process.memoryUsage().rss });
        process.disconnect();
    });
}

start().catch(error => {
    console.error(error);
    process.exit(1);
});
