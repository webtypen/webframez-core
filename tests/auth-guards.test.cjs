const assert = require("node:assert/strict");
const test = require("node:test");
const { database } = require("../test-support/auth-store.cjs");
const { Auth, Config, Model, Request, Response, Route, Router, defineAuth, BearerGuard, CookieGuard,
    ApiKeyGuard, DeviceGuard, Authenticated, MemberOf, Membership, Can, Guest, Policy, UseMiddleware,
    AuthUnavailableError } = require("../dist");

const db = database();
let online = true, granted = true;

class User extends Model {
    static async objectId(id) { return id; }

    static where(key, op, id) {
        return { first: async () => Object.assign(new User(), { _id: id, is_active: true }) };
    }
}

class Tenant extends User {}

class Member extends Model {
    static where() {
        return { where() { return this; }, first: async () => new Member() };
    }
}

class TenantMembership extends Membership {
    resource = Tenant;
    model = Member;
    resourceKey = "_tenant";

    allow() { return granted; }
}

class App extends BearerGuard {
    model = User;
    session = { access: "15m", lifetime: "30d", idle: "7d", database: async () => db, idAdapter: db.idAdapter, allowDynamicEnvironment: true };
    memberships = { tenant: TenantMembership };

    allowSession() {
        if (!online) throw new AuthUnavailableError();
        return true;
    }

    async can(req, key) { return req.auth.memberships?.tenant?.membership instanceof Member && key === "read"; }
}

class Website extends CookieGuard {
    model = User;
}

class Key extends ApiKeyGuard {
    async verify(key) { return key === "fixture" ? { id: 1 } : null; }
}

class Device extends DeviceGuard {
    async verify(id, token) { return id === "test" && token === "fixture" ? { id } : null; }
}

class Records extends Policy {
    async view(req, id) { return req.seen && req.user._id === "alice" && id === "mine"; }
}

class Base {}
class Controller extends Base {
    view() {}
}

class Public {
    login() {}
    key() {}
}

Authenticated(App)(Base);
UseMiddleware("mark")(Base);
MemberOf(TenantMembership)(Controller);
Can("read")(Controller);
Can(Records, "view", "body.id")(Controller.prototype, "view");
Guest()(Public.prototype, "login");
Authenticated(Key)(Public.prototype, "key");

Config.register("auth", defineAuth({ default: "manager", guards: { manager: App, web: Website, key: Key, device: Device } }));
Router.init({ kernel: { controller: { Controller, Public }, middleware: {
    mark(next, reject, req) { req.seen = !!req.user; next(true); },
} }, routesFunction() {
    Route.post("/record", "Controller@view");
    Route.post("/login", "Public@login");
    Route.post("/key", "Public@key");
    Route.auth("/auth", { guard: App });
} });

async function run(path, pair, body = {}, headers = {}) {
    const req = Object.assign(new Request(), { method: "POST", body,
        headers: pair ? { authorization: "Bearer " + pair.auth_token } : headers });
    await Router.handleMiddleware(Router.routesPOST[path][0], req, new Response());
    return req;
}

test("class defaults, cookie isolation, durations, explicit custom guards and route registration", async () => {
    assert.equal(Auth.scope(), Auth.guard(App));
    assert.equal(Auth.scope().configuration.session.accessTokenSeconds, 900);
    assert.equal(Auth.scope().configuration.session.idleTimeoutSeconds, 604800);
    assert.equal(Auth.scope().configuration.session.sessionSeconds, 2592000);
    assert.equal(Auth.guard(Website).configuration.transport, "cookie");
    assert.ok(Router.routesPOST["/auth/refresh"]);
    assert.throws(() => Auth.guard(class Other extends App {}), /Unregistered/);
    assert.throws(() => defineAuth({ default: "main", guards: { main: class Invalid extends App { session = { access: "1month" }; } } }));
    assert.throws(() => Route.auth("/keys", { guard: Key }), /not registered/);
    await assert.rejects(run("/key"), e => e.statusCode === 401);
    assert.equal((await run("/key", null, {}, { "x-api-key": "fixture" })).user.id, 1);
    assert.equal(await Auth.guard(Device).authenticate({ headers: { "x-device-id": "test" } }), null);
    assert.equal((await Auth.guard(Device).authenticate({ headers: { "x-device-id": "test", "x-device-token": "fixture" } })).id, "test");
});

test("inherited guard, kernel middleware, resource binding, policy and permission run in order", async () => {
    const pair = await Auth.scope().sessions.create("alice", null, "tenant-a");
    const input = { _tenant: "tenant-a", id: "mine" };
    await run("/login");
    await assert.rejects(run("/login", pair), e => e.statusCode === 403);
    await assert.rejects(run("/record"), e => e.statusCode === 401);
    await assert.rejects(run("/record", pair, { ...input, _tenant: "other" }), e => e.statusCode === 403);
    await assert.rejects(run("/record", pair, { ...input, id: "other" }), e => e.statusCode === 403);
    const req = await run("/record", pair, input);
    assert.equal(await req.auth.can("read"), true);
    assert.equal(await req.auth.can("write"), false);
    await req.auth.authorize(Records, "view", "mine");
    await assert.rejects(req.auth.authorize(Records, "toString"));
    granted = false;
    await assert.rejects(run("/record", pair, input), e => e.statusCode === 403);
    granted = true;
    const second = await Auth.scope().sessions.create("alice", null, "tenant-a");
    await req.auth.logoutOtherDevices();
    assert.equal(await Auth.scope().sessions.authenticate(second.auth_token), null);
    assert.ok(await Auth.scope().sessions.authenticate(pair.auth_token));
    await req.auth.logout();
    assert.equal(await Auth.scope().sessions.authenticate(pair.auth_token), null);
});

test("an authority outage is not a revocation and cannot grant access", async () => {
    const pair = await Auth.scope().sessions.create("bob");
    const req = Object.assign(new Request(), { method: "POST", body: { refresh_token: pair.refresh_token } });
    online = false;
    try {
        await assert.rejects(run("/record", pair), e => e.statusCode === 503 && e.body.code === "auth_unavailable");
        const res = new Response();
        await Auth.scope().handle("refresh", req, res);
        assert.equal(res.statusCode, 503);
        assert.equal(res.content.refresh_consumed, false);
    } finally { online = true; }
    assert.ok(await Auth.scope().sessions.refresh(pair.refresh_token));
    await Auth.guard(App).revokeAll("bob");
    assert.equal((await Auth.scope().sessions.list("bob")).length, 0);
});
