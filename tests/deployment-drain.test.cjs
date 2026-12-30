const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const net = require("node:net");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { CoreDeploymentProtocols, InteractiveHttpDrain, Route, WebApplication, WebframezHooks } = require("../dist");
const { HttpDrainControl } = require("../dist/Deployment/HttpDrainControl");

test("package metadata advertises exactly the implemented protocols", () => {
    assert.deepEqual(CoreDeploymentProtocols, require("../package.json").webframezDeploymentProtocols);
    assert.ok(Object.isFrozen(CoreDeploymentProtocols));
});

async function setup(t, handler, ready = () => true) {
    const server = http.createServer(handler);
    const drain = new InteractiveHttpDrain({ ready });
    drain.attach({ server });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        drain.close();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });
    return { server, drain, url: "http://127.0.0.1:" + server.address().port };
}

test("a disconnected client cannot turn a still running write into an idle acknowledgement", async t => {
    const started = Promise.withResolvers(), complete = Promise.withResolvers();
    let writes = 0;
    const { server, drain, url } = await setup(t, async (_, response) => {
        started.resolve();
        await complete.promise;
        writes++;
        response.end("ok");
    });
    const request = http.get(url);
    request.on("error", () => {});
    await started.promise;
    request.destroy();
    const closed = once(server, "close");
    assert.equal(await drain.inspect(), false);
    await closed;
    assert.equal(await drain.inspect(), false);
    assert.equal(writes, 0);
    complete.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await drain.inspect(), true);
    assert.equal(writes, 1);
    const listening = once(server, "listening");
    drain.restore();
    await listening;
    assert.equal(await (await fetch(url)).text(), "ok");
    assert.equal(writes, 2);
});

test("on abort, reopen even when the previous request has not completed", async t => {
    const started = Promise.withResolvers(), complete = Promise.withResolvers();
    const { server, drain, url } = await setup(t, async (request, response) => {
        if (request.url === "/work") {
            started.resolve();
            await complete.promise;
        }
        response.end("ok");
    });
    const work = fetch(url + "/work");
    await started.promise;
    assert.equal(await drain.inspect(), false);
    const listening = once(server, "listening");
    drain.restore();
    await listening;
    assert.equal(await (await fetch(url)).text(), "ok");
    complete.resolve();
    assert.equal(await (await work).text(), "ok");
});

test("stale or ambiguous readiness, including observations after hook removal, cannot acknowledge idle", async t => {
    let result = false;
    const { server, drain } = await setup(t, async (_, response) => response.end(), () => result);
    const closed = once(server, "close");
    assert.equal(await drain.inspect(), false);
    await closed;
    for (result of [false, null, "true", 1, {}]) assert.equal(await drain.inspect(), false);
    const check = Promise.withResolvers();
    result = check.promise;
    const stale = drain.inspect();
    const listening = once(server, "listening");
    drain.restore();
    await listening;
    const next = once(server, "close");
    assert.equal(await drain.inspect(), false);
    await next;
    check.resolve(true);
    assert.equal(await stale, false);
    assert.equal(await drain.inspect(), true);
    WebframezHooks.clear("socket.event.start");
    assert.equal(await drain.inspect(), false);
    drain.close();
    drain.restore();
    assert.equal(server.listening, false);
});

test("WebApplication shutdown waits for disconnected writes and observed socket failures", { timeout: 8000 }, async t => {
    const started = Promise.withResolvers(), complete = Promise.withResolvers();
    const listen = http.Server.prototype.listen;
    t.mock.method(http.Server.prototype, "listen", function (port, onListening) {
        return listen.call(this, port, "127.0.0.1", onListening);
    });
    const app = new WebApplication(), drain = new InteractiveHttpDrain({ ready: () => true });
    let writes = 0;
    const server = app.boot({ extensions: [drain], port: 0, routesFunction() {
        Route.get("/drain-fixture", async (_req, res) => {
            started.resolve();
            await complete.promise;
            writes++;
            res.send("ok");
        });
    } });
    t.after(async () => { complete.resolve(); await app.close(); });
    await once(server, "listening");
    const request = http.get("http://127.0.0.1:" + server.address().port + "/drain-fixture");
    request.on("error", () => {});
    await started.promise;
    request.destroy();
    await WebframezHooks.emit("socket.event.start", { operationId: "saving" });
    const close = once(server, "close");
    drain.close();
    let done = false;
    const shutdown = app.close().then(() => { done = true; });
    await close;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(done, false);
    complete.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes, 1);
    assert.equal(done, false);
    await WebframezHooks.emit("socket.event.error", { operationId: "saving" });
    await shutdown;
    assert.equal(done, true);
    assert.equal(WebframezHooks.hasListeners("socket.event.start"), false);
});

test("unsupported handlers, configuration and partial health information fail closed", async t => {
    const server = http.createServer();
    assert.throws(() => new InteractiveHttpDrain());
    const invalid = new InteractiveHttpDrain({ ready: () => true });
    assert.throws(() => invalid.attach({ server }));
    invalid.close();
    const previous = process.env.WEBFRAMEZ_HTTP_DRAIN;
    try {
        delete process.env.WEBFRAMEZ_HTTP_DRAIN;
        assert.equal(InteractiveHttpDrain.configured(), null);
        process.env.WEBFRAMEZ_HTTP_DRAIN = "unexpected";
        assert.throws(() => InteractiveHttpDrain.configured());
    } finally {
        if (previous === undefined) delete process.env.WEBFRAMEZ_HTTP_DRAIN;
        else process.env.WEBFRAMEZ_HTTP_DRAIN = previous;
    }
    const instance = await setup(t, (_, response) => response.end("sync"));
    await (await fetch(instance.url)).text();
    assert.equal(await instance.drain.inspect(), false);
});

test("the socket stays connected across an aborted switch, and a detached write stays busy", { skip: !process.env.WFZ_TEST_SOCKET_TRANSPORT, timeout: 8000 }, async t => {
    const { SocketServer } = require("@webtypen/webframez-sockets");
    const sockets = new SocketServer({ websocketOnly: true });
    const started = Promise.withResolvers(), complete = Promise.withResolvers();
    const namespace = sockets.namespace("/probe", {
        authenticate: () => ({ id: "fixture", scope: "local", principal: {} }),
    });
    namespace.on("save", { schema: { parse: value => value }, handler: async () => {
        started.resolve();
        await complete.promise;
        return true;
    } });
    const { server, drain, url } = await setup(t, async (_, response) => response.end("ok"));
    sockets.attach({ server });
    const clients = [];
    t.after(async () => {
        complete.resolve();
        for (const client of clients) client.close();
        await sockets.close();
    });
    async function connect() {
        const client = new WebSocket(url.replace("http:", "ws:") + "/socket.io/?EIO=4&transport=websocket");
        clients.push(client);
        const packet = async () => (await once(client, "message"))[0].data;
        assert.match(await packet(), /^0\{/);
        client.send("40/probe,");
        assert.match(await packet(), /^40\/probe,/);
        return client;
    }
    const client = await connect();
    assert.equal(await drain.inspect(), false);
    const restored = once(server, "listening");
    drain.restore();
    await restored;
    assert.equal(client.readyState, WebSocket.OPEN);
    client.send('42/probe,["save",{}]');
    await started.promise;
    const closed = once(server, "close");
    assert.equal(await drain.inspect(), false);
    client.close();
    await closed;
    assert.equal(await drain.inspect(), false);
    complete.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await drain.inspect(), true);
    const again = once(server, "listening");
    drain.restore();
    await again;
    (await connect()).close();
});

test("the private control channel checks owner, mode and type before accepting a fixed request", { timeout: 8000 }, async t => {
    const temp = await fs.mkdtemp(join(tmpdir(), "wfz-"));
    const path = join(temp, "local.sock"), server = net.createServer();
    const connected = once(server, "connection");
    server.listen(path);
    await once(server, "listening");
    let ready = false, calls = 0;
    const released = Promise.withResolvers();
    const control = new HttpDrainControl(async () => { calls++; return ready; }, released.resolve);
    t.after(async () => {
        control.stop();
        server.close();
        await fs.rm(temp, { recursive: true, force: true });
    });
    const original = net.createConnection;
    const spy = t.mock.method(net, "createConnection", target => {
        assert.equal(target, "/run/webframez-http-drain/" + process.pid + ".sock");
        return original(path);
    });
    const endpoint = { isSocket: () => true, uid: 0, gid: 0, mode: 0o666 };
    const parent = { isDirectory: () => true, uid: 0, gid: 0, mode: 0o755 };
    let change = {};
    t.mock.method(fs, "lstat", async name => name === "/run/webframez-http-drain" ? { ...parent, ...change.parent } : { ...endpoint, ...change.socket });
    for (change of [{ socket: { uid: 1 } }, { socket: { isSocket: () => false } }, { socket: { mode: 0o600 } },
        { parent: { mode: 0o777 } }, { parent: { gid: 1 } }, { parent: { isDirectory: () => false } }]) {
        await control.connect();
        clearTimeout(control.timer);
    }
    assert.equal(spy.mock.callCount(), 0);
    change = {};
    await control.connect();
    const [socket] = await connected;
    const query = async () => {
        const response = once(socket, "data");
        socket.write("st");
        socket.write("ate\n");
        return (await response)[0].toString();
    };
    assert.equal(await query(), "busy\n");
    ready = true;
    assert.equal(await query(), "idle\n");
    socket.write("stop\n");
    await released.promise;
    assert.equal(calls, 2);
});
