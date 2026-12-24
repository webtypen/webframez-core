const test = require("node:test");
const assert = require("node:assert/strict");
const { createAuthClient } = require("../auth-client");

const url = "https://api.example/api";
const tokens = suffix => ({ auth_token: "id." + suffix, refresh_token: "rotating-" + suffix,
    auth_expires_at: Date.now() + (suffix === "old" ? -60000 : 60000), refresh_expires_at: Date.now() + 3600000 });

function fixture() {
    let pair = tokens("old");
    const state = { failure: "", records: 0, refreshes: 0, expired: 0, pair: () => pair };
    const storage = {
        async load() { return pair; },
        async save(key, value) { pair = value; },
        async clear() { pair = null; },
    };
    state.client = createAuthClient({ transport: "bearer", endpoint: url + "/auth", probeUrl: url + "/status",
        storage, onSessionExpired() { state.expired++; }, session: { recoverOnReconnect: true, recoverOnFocus: true } }, async (path, init) => {
        if (path.endsWith("/status")) {
            if (state.failure === "offline") throw new Error("offline");
            return Response.json({});
        }
        if (path.endsWith("/refresh")) {
            state.refreshes++;
            if (state.failure === "lost") throw new Error("timeout");
            if (state.failure === "gateway") return new Response("", { status: 503 });
            if (state.failure === "revoked") return Response.json({ code: "unauthorized" }, { status: 401 });
            if (state.failure === "sso") return Response.json({ code: "auth_unavailable", refresh_consumed: false }, { status: 503 });
            return Response.json({ ...tokens("new"), status: "success" });
        }
        assert.equal(new Headers(init.headers).get("authorization"), "Bearer id.new");
        state.records++;
        return Response.json({ ok: true });
    });
    return state;
}

test("offline wake-up and explicitly unconsumed refresh wait, then resume exactly once", async () => {
    const state = fixture();
    for (const failure of ["offline", "sso"]) {
        state.failure = failure;
        const response = await state.client.fetch(url + "/heartbeat");
        assert.equal(response.status, 503);
        assert.equal((await response.json()).code, "auth_unavailable");
        assert.equal(state.client.getSnapshot(), "recovering");
        assert.equal(state.pair().refresh_token, "rotating-old");
    }
    assert.equal(state.refreshes, 1);
    assert.equal(state.records, 0);
    state.failure = "";
    await Promise.all([state.client.recover(), state.client.fetch(url + "/heartbeat"), state.client.fetch(url + "/query")]);
    assert.equal(state.refreshes, 2);
    assert.equal(state.records, 2);
    assert.equal(state.expired, 0);
    assert.equal(state.client.getSnapshot(), "ready");
});

test("a lost response or generic gateway failure never replays a possibly used secret", async () => {
    for (const failure of ["lost", "gateway"]) {
        const state = fixture();
        state.failure = failure;
        for (let i = 0; i < 2; i++) {
            const response = await state.client.fetch(url + "/heartbeat");
            assert.equal((await response.json()).code, "auth_recovery_required");
        }
        assert.equal(state.pair().refresh_token, "");
        assert.equal(state.refreshes, 1);
        assert.equal(state.expired, 0);
        assert.equal(state.records, 0);
    }
});

test("revocations clear credentials and notify once", async () => {
    const state = fixture();
    state.failure = "revoked";
    assert.equal((await state.client.fetch(url + "/heartbeat")).status, 401);
    assert.equal(state.pair(), null);
    assert.equal(state.expired, 1);
});
