const test = require("node:test");
const assert = require("node:assert/strict");
const { AuthScope, Model, Request, Response, SessionAuth } = require("../dist");
const { database } = require("../test-support/auth-store.cjs");

for (const transport of ["bearer", "cookie"]) {
    test(transport + " connection revalidation checks membership without extending an idle session", async t => {
        const db = database();
        const user = Object.assign(new Model(), { _id: "alice" });
        const resource = Object.assign(new Model(), { _id: "tenant-a" });
        const membership = Object.assign(new Model(), { user: "alice", tenant: "tenant-a" });

        class User extends Model {
            static async objectId(value) { return value; }

            static where() { return { first: async () => user }; }
        }

        class Membership extends Model {
            static where() {
                return {
                    where() { return this; },
                    async first() { return membership; },
                    async get() { return [membership]; },
                };
            }
        }

        let authenticated = 0;
        const scope = new AuthScope({
            model: User, transport, origin: "https://example.test", key: "shared",
            session: { database: async () => db, idAdapter: db.idAdapter, environment: "tenant-a" },
            onAuthenticate: () => { authenticated++; },
            memberships: {
                tenant: {
                    model: Membership, sessionEnvironmentKey: "_id",
                    bindings: [{ user: { foreignKey: "user", localKeys: ["_id"] }, resource: { foreignKey: "tenant", localKeys: ["_id"] } }],
                },
            },
        });
        const pair = await scope.sessions.create("alice");
        const touched = t.mock.method(scope.sessions, "touch", async () => {});
        const req = Object.assign(new Request(), { method: "POST" });
        const context = await scope.resolveBoundSession(req, pair.session.id);
        assert.equal(context.user, user);
        assert.equal(req.auth, context);
        assert.equal(Object.keys(req).includes("auth"), false);
        assert.equal(await scope.authorizeMembership(req, "tenant", resource), membership);
        let allowed = false;
        await scope.middleware({ required: true })(() => { allowed = true; }, assert.fail, req, new Response());
        assert.ok(allowed);
        assert.equal(authenticated, 1);
        assert.equal(touched.mock.callCount(), 0);

        const injected = Object.assign(new Request(), { auth: context, body: { sessionId: pair.session.id } });
        assert.equal(await scope.resolve(injected), null);
        assert.ok(await scope.resolveBoundSession(new Request(), pair.session.id, { active: true }));
        assert.equal(touched.mock.callCount(), 1);
        user.is_active = false;
        assert.equal(await scope.resolveBoundSession(req, pair.session.id), null);
        assert.equal(req.auth, null);
        user.is_active = true;

        const events = [];
        const unsubscribe = SessionAuth.onRevoke(event => { events.push(event); });
        t.after(unsubscribe);
        await scope.sessions.revoke(pair.session.id);
        assert.equal(await scope.resolveBoundSession(req, pair.session.id), null);
        await scope.sessions.create("alice");
        await scope.sessions.revokeAll("alice");
        const expected = { scope: "shared", audience: "https://example.test", issuer: "https://example.test", environment: "tenant-a" };
        assert.deepEqual(events, [{ ...expected, sessionId: pair.session.id }, { ...expected, subject: "alice" }]);
        unsubscribe();
        const next = await scope.sessions.create("alice");
        await scope.sessions.revoke(next.session.id);
        assert.equal(events.length, 2);
    });
}
