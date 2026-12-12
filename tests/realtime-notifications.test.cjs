const test = require("node:test");
const assert = require("node:assert/strict");
const {
    DBConnection, Notification, NotificationService, Request, Response, BaseNotificationsController, dispatchNotifications,
} = require("../dist");
const { database } = require("../test-support/auth-store.cjs");

function fixture(t) {
    const db = database();
    const account = { _id: "alice" };
    const previous = {
        registry: NotificationService.registry,
        targetRegistry: NotificationService.targetRegistry,
        notificationsConfig: NotificationService.notificationsConfig,
    };
    t.after(() => Object.assign(NotificationService, previous));
    NotificationService.registry = {};
    NotificationService.targetRegistry = { user: { resolve: async ({ target_id }) => ({ _id: target_id }) } };
    NotificationService.notificationsConfig = {};
    NotificationService.registerType({ key: "archive", mode: "changing", targets: ["user"], title: "Archive" });
    t.mock.method(DBConnection, "getIdAdapter", () => db.idAdapter);
    const request = (__type, extra) => Object.assign(new Request(), {
        auth: { user: account }, body: { __type, target: "user", target_id: "alice", ...extra },
    });
    return { request, account };
}

test("inbox dispatch matches HTTP, enforces ownership and rejects administrative operations", async t => {
    const { request } = fixture(t);
    const sample = Object.assign(new Notification(), { _id: "notification-1", key: "archive" });
    const load = t.mock.method(NotificationService, "loadNotifications", async () => [sample, sample]);
    t.mock.method(NotificationService, "getUnreadCount", async () => 2);
    t.mock.method(NotificationService, "getUnviewedCount", async () => 1);
    const controller = new BaseNotificationsController();
    const res = new Response();
    await controller.endpoint(request("list", { limit: 1 }), res);
    const result = await dispatchNotifications(request("list", { limit: 1 }));
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.body, res.content);
    assert.equal(result.body.data.entries.length, 1);
    assert.equal(result.body.data.has_more, true);
    for (const action of ["list", "counts", "details", "mark_one_as_read", "mark_all_as_read", "mark_all_as_viewed"]) {
        assert.equal((await dispatchNotifications(request(action, { target_id: "bob" }))).statusCode, 404);
    }
    assert.equal(load.mock.callCount(), 2);
    for (const action of ["create", "save_preferences", "constructor", "__proto__", ["list"]]) {
        assert.equal((await dispatchNotifications(request(action))).statusCode, 400);
    }
    assert.equal((await dispatchNotifications(request("counts", { target: "__proto__" }))).statusCode, 400);
});

test("invalidation follows committed writes, including future visibility and queue failure without a request", async t => {
    const { request, account } = fixture(t);
    const events = [];
    const stop = NotificationService.onChange(change => { events.push({ ...change, showAt: change.notification?.show_at }); });
    t.after(stop);
    t.mock.method(Notification.prototype, "save", async function () { this._id = "entry"; return this; });
    t.mock.method(Notification.prototype, "update", async () => {});
    t.mock.method(DBConnection, "getConnection", async () => ({}));
    t.mock.method(DBConnection, "documentStore", () => ({ collection: () => ({
        async updateMany() { return { matchedCount: 1 }; },
        async updateOne() { return { matchedCount: 1 }; },
    }) }));
    const context = { target: "user", target_id: "alice", targetModel: account, request: request("counts") };
    const later = new Date(Date.now() + 180000);
    const entry = await NotificationService.create("archive", {}, { ...context, showAt: later, baseData: { tenant: "tenant-a" } });
    assert.equal(events[0].showAt, later);
    assert.equal(events[0].request, context.request);
    t.mock.method(Notification, "where", () => ({ first: async () => entry }));
    await NotificationService.markAsViewed(entry);
    await NotificationService.markAsRead(entry);
    await NotificationService.markAsRead(entry);
    await NotificationService.markAllAsViewed(context);
    await NotificationService.markAllAsRead(context);
    await NotificationService.updateNotification(entry, { payload: { count: 10 } });
    await NotificationService.setChangingStatus(entry, "success");
    assert.equal(await NotificationService.setQueueJobFailureStatus("entry"), true);
    assert.deepEqual(events.map(event => event.kind), ["created", "viewed", "read", "viewed_all", "read_all", "updated", "status", "status"]);
    for (const event of events) {
        assert.equal(event.target, "user");
        assert.equal(event.target_id, "alice");
        assert.equal(event.targetModel, account);
    }
    assert.equal(events.at(-1).request, undefined);
    assert.equal(events.at(-1).notification.tenant, "tenant-a");
    stop();
    await NotificationService.markAllAsRead(context);
    assert.equal(events.length, 8);
});
