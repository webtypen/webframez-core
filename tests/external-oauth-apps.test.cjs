const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { DBConnection, ExternalOAuthApps } = require('../dist');
const { database } = require('../test-support/auth-store.cjs');

const callbackUrl = 'https://app.example.com/oauth2/apps/callback';
const app = {
    id: 'microsoft', name: 'Microsoft 365', provider: 'office', clientId: 'application-id', clientSecret: 'server-client-secret',
    authorizationUrl: 'https://login.example.com/authorize', tokenUrl: 'https://login.example.com/token',
    scopes: ['offline_access', 'Files.Read'],
};

function setup(t, apps = [app]) {
    const db = database();
    const scope = { userId: 'user', tenantId: 'tenant', membershipId: 'member' };
    const request = { session: scope };
    const validMemberships = new Set([scope.membershipId, 'other-member']);
    t.mock.method(DBConnection, 'getDocumentStore', async () => db);
    t.mock.method(DBConnection, 'runQuery', query => db.collection(query.queryTable)
        .findOne(Object.fromEntries(query.query.map(entry => [entry.column, entry.value]))));
    ExternalOAuthApps.configure({
        apps, callbackUrl, encryptionKey: Buffer.alloc(32, 8),
        resolveScope: req => req.session,
        validateScope: identity => identity.tenantId === 'tenant' && validMemberships.has(identity.membershipId),
    });
    t.after(() => ExternalOAuthApps.configure());
    return { db, request, validMemberships };
}

test('registered apps use a private, single-use PKCE exchange and bind credentials to memberships', async t => {
    const { db, request, validMemberships } = setup(t);
    let used = 0;
    const link = new URL((await ExternalOAuthApps.connect(request, app.id)).authorizationUrl);
    const state = link.searchParams.get('state');
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
        used++;
        assert.equal(url, app.tokenUrl);
        assert.equal(opts.redirect, 'error');
        assert.equal(opts.body.get('client_secret'), app.clientSecret);
        assert.equal(opts.body.get('redirect_uri'), callbackUrl);
        assert.equal(opts.body.get('code'), 'approval');
        assert.equal(createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'), link.searchParams.get('code_challenge'));
        return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', token_type: 'Bearer', expires_in: 3600 });
    });
    assert.equal(link.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(link.searchParams.get('scope'), 'offline_access Files.Read');
    assert.doesNotMatch(link.toString(), /server-client-secret/);
    await ExternalOAuthApps.finish(state, 'approval');
    const apps = await ExternalOAuthApps.list(request);
    assert.deepEqual(apps.map(({ id, connected }) => ({ id, connected })), [{ id: app.id, connected: true }]);
    assert.doesNotMatch(JSON.stringify(apps), /fixture-|clientSecret/);
    assert.doesNotMatch(JSON.stringify([...db.tables.get('external_oauth_connections').values()]), /fixture-access|fixture-refresh/);
    assert.equal((await ExternalOAuthApps.token(request, app.id)).accessToken, 'fixture-access');
    await assert.rejects(ExternalOAuthApps.finish(state, 'approval'), /abgelaufen/);
    await assert.rejects(ExternalOAuthApps.token({ session: { ...request.session, membershipId: 'other-member' } }, app.id), /Verbinde zuerst/);
    validMemberships.delete('member');
    assert.deepEqual(await ExternalOAuthApps.list(request), []);
    await assert.rejects(ExternalOAuthApps.token(request, app.id), { status: 403 });
    assert.equal(used, 1);
});

test('a replaced or disconnected flow cannot link an account later', async t => {
    const { request, validMemberships } = setup(t);
    t.mock.method(globalThis, 'fetch', () => assert.fail('superseded or unauthorized consent must not be exchanged'));
    const start = async () => new URL((await ExternalOAuthApps.connect(request, app.id)).authorizationUrl).searchParams.get('state');
    const old = await start();
    const replaced = await start();
    await assert.rejects(ExternalOAuthApps.finish(old, 'approval'), /ersetzt/);
    await ExternalOAuthApps.disconnect(request, app.id);
    await assert.rejects(ExternalOAuthApps.finish(replaced, 'approval'), /ersetzt/);
    const revoked = await start();
    validMemberships.delete('member');
    await assert.rejects(ExternalOAuthApps.finish(revoked, 'approval'), { status: 403 });
});

test('server-owned legacy adapters reuse existing credentials; disconnect suppresses fallback', async t => {
    const legacy = { ...app, legacy: {
        status: async scope => ({ connected: scope.membershipId === 'member', account: { id: 'microsoft-user', label: 'mara@example.com' } }),
        token: async scope => {
            assert.equal(scope.membershipId, 'member');
            return { accessToken: 'legacy-access', scopes: ['Files.Read'] };
        },
    } };
    const { request } = setup(t, [legacy]);
    assert.equal((await ExternalOAuthApps.status(request, app.id)).legacy, true);
    assert.equal((await ExternalOAuthApps.token(request, app.id)).accessToken, 'legacy-access');
    await ExternalOAuthApps.disconnect(request, app.id);
    assert.equal((await ExternalOAuthApps.status(request, app.id)).connected, false);
    await assert.rejects(ExternalOAuthApps.token(request, app.id), { status: 409 });
});

test('concurrent consumers reuse a single rotated OAuth2 token', async t => {
    const { request } = setup(t);
    const start = new URL((await ExternalOAuthApps.connect(request, app.id)).authorizationUrl);
    let refreshes = 0;
    t.mock.method(globalThis, 'fetch', async (_url, opts) => {
        if (opts.body.get('grant_type') === 'refresh_token') {
            assert.equal(opts.body.get('refresh_token'), 'first-refresh');
            refreshes++;
            return Response.json({ access_token: 'fresh-token', refresh_token: 'fresh-refresh', token_type: 'Bearer', expires_in: 3600 });
        }
        return Response.json({ access_token: 'old-token', refresh_token: 'first-refresh', token_type: 'Bearer', expires_in: 1 });
    });
    await ExternalOAuthApps.finish(start.searchParams.get('state'), 'approval');
    const tokens = await Promise.all([ExternalOAuthApps.token(request, app.id), ExternalOAuthApps.token(request, app.id)]);
    assert.deepEqual(tokens.map(token => token.accessToken), ['fresh-token', 'fresh-token']);
    assert.equal(refreshes, 1);
});

test('existing-only registrations report usable legacy accounts and cannot start browser consent', async t => {
    const legacy = { ...app, legacy: {
        status: async () => ({ connected: true }),
        token: async () => ({ accessToken: 'existing', scopes: ['Files.Read'] }),
    } };
    const { request } = setup(t, [legacy]);
    ExternalOAuthApps.configure({
        apps: [legacy], encryptionKey: Buffer.alloc(32, 8),
        resolveScope: req => req.session, validateScope: () => true,
    });
    const status = await ExternalOAuthApps.status(request, app.id);
    assert.equal(status.connected, true);
    assert.equal(status.canConnect, false);
    await assert.rejects(ExternalOAuthApps.connect(request, app.id), { status: 409 });
    assert.equal((await ExternalOAuthApps.token(request, app.id)).accessToken, 'existing');
});
