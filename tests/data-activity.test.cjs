const assert = require('node:assert/strict');
const test = require('node:test');
const { Model, ModelPersistence, DataBuilder, ModelForm, Forms, Field, DataActivity, DataActivityEntry,
    Config, DBConnection, ErrorHandler, createDataActivityTextPatch, applyDataActivityTextPatch } = require('../dist');
const { database } = require('./persistence-memory.cjs');

function fixture(t, config = { enabled: true }) {
    const stores = new Map(), writes = [], errors = [];
    const db = (connection = 'main') => {
        if (!stores.has(connection)) stores.set(connection, database());
        return stores.get(connection);
    };
    const originalGet = Config.get.bind(Config);
    t.mock.method(Config, 'get', key => key === 'dataActivity' ? config : key === 'database.defaultConnection' ? 'main' : originalGet(key));
    t.mock.method(DBConnection, 'getDocumentStore', async connection => db(connection));
    t.mock.method(DBConnection, 'getIdAdapter', () => ({ normalize: value => value, create: value => value, equals: (a, b) => a === b }));
    t.mock.method(DBConnection, 'execute', async (command, connection) => {
        writes.push(command);
        const collection = db(connection).collection(command.table);
        if (command.type === 'insertOne') return collection.insertOne(command.data);
        if (command.type === 'updateOne') return collection.updateOne(command.filter, { $set: command.data });
        throw Error(command.type);
    });
    t.mock.method(DBConnection, 'getDriver', async () => ({ onModelSave(model, result) {
        if (result?.insertedId != null) model[model.__primaryKey] = result.insertedId;
        return model;
    } }));
    t.mock.method(DBConnection, 'runQuery', async query => {
        const model = typeof query.modelMapping === 'function' ? new query.modelMapping() : query.modelMapping;
        const filter = Object.fromEntries(query.query.map(clause => [clause.column, clause.value]));
        const collection = db(model?.__connection).collection(query.queryTable);
        if (query.mode === 'deleteOne') return collection.deleteOne(filter);
        if (query.mode === 'delete') return collection.deleteMany(filter);
        return collection.find(filter).toArray();
    });
    t.mock.method(ErrorHandler, 'report', async (error, context) => errors.push({ error, context }));
    class Post extends Model {
        __table = 'posts';
        __dataActivity = { nameFields: ['title', 'number'], excludeFields: ['private.note'] };
        __hidden = ['hidden'];
        static __schema = { version: '1', primaryKeyPlain: true, fields: { title: { type: 'string' }, body: { type: 'string' } } };
    }
    return { Post, db, writes, errors, config, events: (connection = 'main') => db(connection).table(config.collection || 'data_activities') };
}

test('default disabled has no capture reads, validation or metadata persistence; model overrides global', async t => {
    const { Post, db, events, writes, config } = fixture(t, {});
    Post.__schema.fields.required = { type: 'string', required: true };
    const row = await Object.assign(new Post(), { title: 'unvalidated' }).save();
    assert.equal(db().reads.size, 0);
    assert.equal(events().length, 0);
    assert.equal('__dataActivity' in writes[0].data, false);
    row.__dataActivity = true;
    await row.update({ title: 'tracked' });
    assert.equal(events().length, 1);
    config.enabled = true;
    row.__dataActivity = false;
    const reads = db().reads.get('posts');
    await row.update({ title: 'not tracked' });
    assert.equal(events().length, 1);
    assert.equal(db().reads.get('posts'), reads);
});

test('CRUD stores only update diffs, historical names and metadata for create/delete', async t => {
    const { Post, events, db } = fixture(t);
    const row = await Object.assign(new Post(), { title: 'First', number: 42, nested: { unchanged: 1, value: 'old' }, hidden: 'hidden-secret', password: 'password-secret', private: { note: 'private-secret' } }).save();
    assert.equal(events()[0].action, 'create');
    assert.equal(events()[0].recordName, 'First 42');
    assert.equal(events()[0].changes, undefined);
    await row.update({ title: 'Second', 'nested.value': 'new', nullable: null });
    const event = events()[1];
    assert.equal(event.action, 'update');
    assert.equal(event.previousRecordName, 'First 42');
    assert.equal(event.recordName, 'Second 42');
    assert.deepEqual(event.changes.map(c => c.path), [['title'], ['nested', 'value'], ['nullable']]);
    assert.equal(event.changes[2].kind, 'add');
    assert.equal(event.changes[2].after, null);
    await row.update({ title: 'Second', hidden: 'another-secret', '__builder.updated_at': new Date() });
    assert.equal(events().length, 2);
    assert.equal(await row.delete(), true);
    assert.equal(events().length, 3);
    assert.equal(events()[2].action, 'delete');
    assert.equal(events()[2].recordName, 'Second 42');
    assert.equal(events()[2].changes, undefined);
    assert.equal(JSON.stringify(events()).includes('secret'), false);
    assert.equal(db().table('posts').length, 0);
    await row.delete();
    assert.equal(events().length, 3);
});

test('save with a missing preassigned ID retains update semantics, no activity and no insert', async t => {
    const { Post, db, events, writes } = fixture(t);
    await Object.assign(new Post(), { _id: 'missing', title: 'No insert' }).save();
    assert.equal(db().table('posts').length, 0);
    assert.equal(writes[0].type, 'updateOne');
    assert.equal(events().length, 0);
});

test('text patches roundtrip Unicode, distant edits, large rewrites and reject incorrect bases', () => {
    const cases = [
        ['', ''], ['', '😀'], ['😀', ''], ['abc', 'xyz'], ['abc', 'axc'],
        ['a'.repeat(2000) + '\nfirst😀\n' + 'b'.repeat(2000) + '\nlast', 'a'.repeat(2000) + '\nnext😀\n' + 'b'.repeat(2000) + '\nend'],
        ['x'.repeat(4000), 'y'.repeat(4000)], ['\r\nαβ\n', '\nα😀β\r\n'],
    ];
    let seed = 42;
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) % 7;
    for (let i = 0; i < 80; i++) {
        const left = Array.from({ length: 60 }, () => ['a', 'b', 'c', '\n', '😀', 'é', ' '][random()]).join('');
        cases.push([left, left.slice(0, 15) + 'replacement' + left.slice(24, 45) + 'last' + left.slice(48)]);
    }
    for (const [before, after] of cases) {
        const patch = createDataActivityTextPatch(before, after);
        assert.equal(applyDataActivityTextPatch(before, patch), after);
        assert.equal(applyDataActivityTextPatch(after, patch, true), before);
        assert.throws(() => applyDataActivityTextPatch(before + 'wrong', patch), /base/);
    }
    const patch = createDataActivityTextPatch('a'.repeat(10000) + 'old' + 'b'.repeat(10000), 'a'.repeat(10000) + 'new' + 'b'.repeat(10000));
    assert.ok(JSON.stringify(patch).length < 500);
});

test('stored long strings use patches and array changes use positions', async t => {
    const { Post, db, events } = fixture(t);
    db().table('posts').push({ _id: 'p', body: 'a'.repeat(1500) + 'old', items: [{ value: 1 }, 2], removed: true });
    const row = Object.assign(new Post(), { _id: 'p' });
    await row.update({ body: 'a'.repeat(1500) + 'new', items: [{ value: 2 }] });
    const changes = events()[0].changes;
    assert.equal(changes[0].kind, 'text');
    assert.equal(changes[0].before, undefined);
    assert.deepEqual(changes.slice(1).map(change => [change.path, change.kind]), [[['items', 0, 'value'], 'replace'], [['items', 1], 'remove']]);
    assert.equal(applyDataActivityTextPatch('a'.repeat(1500) + 'old', changes[0].patch), 'a'.repeat(1500) + 'new');
});

test('concurrent requests resolve authenticated identity at write time and project safe metadata', async t => {
    const { Post, events, config } = fixture(t);
    config.resolveContext = req => req?.apiKey ? {
        actor: { type: 'apiKey', id: req.apiKey._id }, apiKey: { id: req.apiKey._id, name: 'Integration', secret: 'never-copy' },
        user: { id: req.user._id }, session: { id: req.session._id }, tenant: req.env._id,
        request: req,
    } : undefined;
    await Promise.all(['one', 'two'].map((id, index) => {
        const req = {};
        return DataActivity.withRequest(req, async () => {
            await new Promise(resolve => setTimeout(resolve, index ? 1 : 8));
            req.auth = { user: {}, session: { subject: id, id: 'session-' + id, issuer: 'app', environment: 'env' } };
            await Object.assign(new Post(), { title: id }).save();
        });
    }));
    for (const event of events()) {
        assert.equal(event.actor.id, event.recordName);
        assert.equal(event.session.id, 'session-' + event.actor.id);
        assert.equal(event.environment, 'env');
    }
    assert.notEqual(events()[0].requestId, events()[1].requestId);
    await DataActivity.withRequest({ apiKey: { _id: 'key', secret: 'never-copy' }, user: { _id: 'customer' }, session: { _id: 'session' }, env: { _id: 'tenant' } },
        () => Object.assign(new Post(), { title: 'api' }).save());
    assert.equal(events()[2].actor.type, 'apiKey');
    assert.equal(events()[2].apiKey.id, 'key');
    assert.equal(events()[2].user.id, 'customer');
    assert.equal(events()[2].tenant, 'tenant');
    assert.equal(JSON.stringify(events()).includes('never-copy'), false);
    await DataActivity.withContext({ actor: { type: 'system', id: 'import' }, source: { type: 'job', name: 'Import' } }, () => new Post().save());
    assert.equal(events()[3].source.type, 'job');
    await new Post().save();
    assert.equal(events()[4].actor.type, 'unknown');
});

test('DataBuilder deduplicates saveHandler, respects false override and tracks other records independently', async t => {
    const { Post, db, events } = fixture(t);
    class Other extends Model { __table = 'other'; }
    Post.__schema.saveHandler = async data => {
        await Object.assign(new Other(), { title: 'side effect' }).save();
        const model = await Object.assign(new Post(), data).save();
        return { id: model._id };
    };
    const builder = new DataBuilder().registerModelType('posts', Post);
    const req = { body: { __builder_type: 'posts', __builder_id: 'new', data: { title: 'form' } } };
    await builder.save(db(), req);
    assert.equal(events().filter(event => event.collection === 'posts').length, 1);
    assert.equal(events().find(event => event.collection === 'posts').source.name, 'posts');
    assert.equal(events().filter(event => event.collection === 'other').length, 1);
    builder.getType('posts').dataActivity = false;
    await builder.save(db(), req);
    assert.equal(events().filter(event => event.collection === 'posts').length, 1);
    assert.equal(events().filter(event => event.collection === 'other').length, 2);
});

test('DataBuilder with existing persistence observers logs transformed data once and does not add validation', async t => {
    const { Post, db, events } = fixture(t);
    let prepares = 0;
    const stop = ModelPersistence.observe({ matches: model => model === Post, prepare: async context => {
        prepares++;
        if (context.after) context.after.title = 'transformed';
    }, committed: async () => {} });
    t.after(stop);
    Post.__schema.saveHandler = async data => ({ id: (await Object.assign(new Post(), data).save())._id });
    const builder = new DataBuilder().registerModelType('posts', Post);
    await builder.save(db(), { body: { __builder_type: 'posts', __builder_id: 'new', data: { title: 'form' } } });
    assert.equal(prepares, 1);
    assert.equal(events().length, 1);
    assert.equal(events()[0].recordName, 'transformed');
    assert.equal(db().table('posts')[0].title, 'transformed');
});

test('registered types without Models and individual ModelForms support server-only overrides', async t => {
    const { Post, db, events } = fixture(t, { enabled: false });
    const builder = new DataBuilder().registerType({ key: 'plain', singular: 'Plain', plural: 'Plain', dataActivity: true,
        schema: { collection: 'plain', version: '1', primaryKeyPlain: true, fields: { title: { type: 'string' } } } });
    await builder.save(db(), { body: { __builder_type: 'plain', __builder_id: 'new', data: { title: 'plain' } } });
    assert.equal(events().length, 1);
    class Form extends ModelForm {
        key = 'main';
        dataActivity = { enabled: true, nameFields: ['title'] };
        layout() { return [this.field('title')]; }
    }
    Forms(() => [Form])(Post);
    builder.registerModelType('posts', Post);
    await builder.save(db(), { body: { __builder_type: 'posts:main', __builder_id: 'new', data: { title: 'tracked form', dataActivity: false } } });
    // Unknown submitted settings are rejected by structured form validation.
    assert.equal(events().length, 1);
    await builder.save(db(), { body: { __builder_type: 'posts:main', __builder_id: 'new', data: { title: 'tracked form' } } });
    assert.equal(events().length, 2);
    assert.equal(events()[1].recordName, 'tracked form');
    const resolved = await builder.forms.resolve(builder.getType('posts:main'), {});
    const publicType = await builder.typeForFrontend(resolved.type, {}, true);
    assert.equal('dataActivity' in publicType, false);
    assert.equal('dataActivity' in publicType.forms.main, false);
});

test('atomic and bulk methods retain arguments/results and log safe operation summaries', async t => {
    const { Post, db, events } = fixture(t);
    db().table('posts').push({ _id: 'p', status: 'pending' });
    const updated = await Post.findOneAndUpdate({ _id: 'p', status: 'pending' }, { $set: { status: 'running' } });
    assert.ok(updated instanceof Post);
    assert.equal(await Post.findOneAndUpdate({ _id: 'p', status: 'pending' }, { $set: { status: 'running' } }), null);
    const result = await Post.updateManyWhere({ $or: [{ 'private.note': 'secret-filter' }, { _id: 'p' }] },
        { $set: { password: 'secret-password', hidden: 'secret-hidden', 'private.note': 'secret-note', title: 'safe' } });
    assert.deepEqual(result, { matchedCount: 1 });
    assert.equal(events().length, 3);
    assert.equal(events()[0].action, 'operation');
    assert.equal(events()[0].recordId, 'p');
    assert.equal(events()[1].operation.result.matched, false);
    assert.equal(events()[2].operation.result.matchedCount, 1);
    assert.equal(events()[2].operation.result.modifiedCount, undefined);
    assert.equal(JSON.stringify(events()).includes('secret'), false);
    assert.equal(await Post.where('_id', '=', 'p').delete(), true);
    assert.equal(events()[3].operation.result.deletedCount, 1);
});

test('log read/write/resolver failures never fail the business write or leak documents in error reports', async t => {
    const { Post, db, events, errors, config } = fixture(t);
    const getStore = DBConnection.getDocumentStore;
    t.mock.method(DBConnection, 'getDocumentStore', async connection => {
        const store = await getStore(connection);
        return { collection(name) {
            const collection = store.collection(name);
            if (name === 'data_activities') collection.insertOne = async () => { throw Error('secret-driver-payload'); };
            return collection;
        } };
    });
    await new Post().save();
    assert.equal(db().table('posts').length, 1);
    assert.equal(errors.length, 1);
    assert.equal(JSON.stringify(errors).includes('secret-driver-payload'), false);
    config.resolveContext = () => { throw Error('resolver'); };
    await new Post().save();
    assert.equal(db().table('posts').length, 2);
    assert.equal(events().length, 0);
    assert.equal(errors.length, 2);
});

test('failed business writes emit no activity; activity collection never tracks itself', async t => {
    const { Post, events, config } = fixture(t);
    t.mock.method(DBConnection, 'execute', async () => { throw Error('write rejected'); });
    await assert.rejects(new Post().save(), /write rejected/);
    assert.equal(events().length, 0);
    let ran = 0;
    await DataActivity.track({ model: new DataActivityEntry(), setting: true, action: 'save' }, async () => ran++);
    config.collection = 'custom_activity';
    await DataActivity.track({ model: new DataActivityEntry(), setting: true, action: 'save' }, async () => ran++);
    assert.equal(ran, 2);
    assert.equal(events().length, 0);
});

test('logs follow model connection or configured central connection, preserving target connection', async t => {
    const { Post, events, config } = fixture(t);
    const row = Object.assign(new Post(), { __connection: 'tenant', title: 'tenant' });
    await row.save();
    assert.equal(events().length, 0);
    assert.equal(events('tenant').length, 1);
    assert.equal(events('tenant')[0].connection, 'tenant');
    config.connection = 'audit';
    await row.update({ title: 'central log' });
    assert.equal(events('audit').length, 1);
    assert.equal(events('audit')[0].connection, 'tenant');
});

test('a form handler can create another record of the same model before its target', async t => {
    const { Post, db, events } = fixture(t);
    Post.__schema.saveHandler = async data => {
        await Object.assign(new Post(), { title: 'other record' }).save();
        const target = await Object.assign(new Post(), data).save();
        return { id: target._id };
    };
    const builder = new DataBuilder().registerModelType('posts', Post);
    builder.getType('posts').dataActivity = false;
    await builder.save(db(), { body: { __builder_type: 'posts', __builder_id: 'new', data: { title: 'excluded target' } } });
    assert.deepEqual(events().map(event => event.recordName), ['other record']);
    builder.getType('posts').dataActivity = true;
    await builder.save(db(), { body: { __builder_type: 'posts', __builder_id: 'new', data: { title: 'included target' } } });
    assert.equal(events().length, 3);
    assert.equal(events().filter(event => event.recordName === 'included target').length, 1);
    assert.equal(events().filter(event => event.recordName === 'other record').length, 2);
});

test('successful nested writes remain visible when a later custom handler throws', async t => {
    const { Post, db, events } = fixture(t);
    db().table('posts').push({ _id: 'p', title: 'before' });
    Post.__schema.saveHandler = async data => {
        await Object.assign(new Post(), data).save();
        throw Error('later failure');
    };
    const builder = new DataBuilder().registerModelType('posts', Post);
    await assert.rejects(builder.save(db(), { body: { __builder_type: 'posts', __builder_id: 'p', data: { title: 'persisted' } } }), /later failure/);
    assert.equal(events().length, 1);
    assert.equal(events()[0].recordName, 'persisted');
});

test('custom delete handler logs actual deletion once; rejected/no-op handlers produce no false deletion', async t => {
    const { Post, db, events } = fixture(t);
    db().table('posts').push({ _id: 'p', title: 'deleted name' });
    Post.__schema.deleteHandler = async data => Object.assign(new Post(), data).delete();
    const builder = new DataBuilder().registerModelType('posts', Post);
    await builder.delete(db(), { body: { __builder_type: 'posts', __builder_id: 'p', data: {} } });
    assert.equal(events().length, 1);
    assert.equal(events()[0].action, 'delete');
    assert.equal(events()[0].recordName, 'deleted name');
    assert.equal(events()[0].changes, undefined);
    db().table('posts').push({ _id: 'q', title: 'kept' });
    builder.getType('posts').schema.deleteHandler = async () => {};
    await builder.delete(db(), { body: { __builder_type: 'posts', __builder_id: 'q', data: {} } });
    assert.equal(events().length, 1);
});

test('snapshot read failures are fail-open and reporting writes cannot recurse', async t => {
    const { Post, db, events, errors } = fixture(t);
    db().table('posts').push({ _id: 'p', title: 'before' });
    t.mock.method(DBConnection, 'getDocumentStore', async () => { throw Error('unavailable'); });
    await Object.assign(new Post(), { _id: 'p' }).update({ title: 'saved' });
    assert.equal(db().table('posts')[0].title, 'saved');
    assert.equal(errors.length, 1);
    assert.equal(events().length, 0);
    let reports = 0;
    t.mock.method(ErrorHandler, 'report', async () => { reports++; await new Post().save(); });
    await Object.assign(new Post(), { _id: 'p' }).update({ title: 'saved again' });
    assert.equal(reports, 1);
    assert.equal(db().table('posts').length, 2);
});

test('router middleware identity and ApiFunction source reach Model writes in Lambda/HTTP dispatch', async t => {
    const { Router, Route, ApiFunction, ApiScope, ApiScopeRegistry } = require('../dist');
    const { Post, events, config } = fixture(t);
    config.resolveContext = req => req?.apiKey ? { actor: { type: 'apiKey', id: req.apiKey._id }, apiKey: { id: req.apiKey._id } } : undefined;
    class Create extends ApiFunction {
        key = 'create';
        params = {};
        async handle() { await Object.assign(new Post(), { title: 'api' }).save(); return { status: 'success' }; }
    }
    class Scope extends ApiScope {
        key = 'activity';
        apiBasePath = '/activity-api';
        functions = [Create];
        async middleware(req) { req.apiKey = { _id: 'validated-api-key' }; return {}; }
    }
    Router.init({ mode: 'aws-lambda', basename: '', kernel: { middleware: {
        auth: (next, _reject, req) => {
            req.auth = { user: {}, session: { subject: 'authenticated-user', id: 'auth-session', issuer: 'app' } };
            next(true);
        },
    } }, routesFunction() {
        Route.post('/activity-http', async () => { await Object.assign(new Post(), { title: 'http' }).save(); return { status: 'success' }; }, { middleware: ['auth'] });
        ApiScopeRegistry.register({ kernel: { apiScopes: [Scope] }, modulesLoader: null });
    } });
    for (const path of ['/activity-http', '/activity-api/create']) {
        const response = await Router.handleRequest(null, null, { event: { rawPath: path, headers: { 'content-type': 'application/json' },
            requestContext: { http: { method: 'POST', path } }, body: '{}' } });
        assert.equal(response.statusCode, 200);
    }
    assert.equal(events().length, 2);
    assert.equal(events()[0].actor.id, 'authenticated-user');
    assert.equal(events()[0].session.id, 'auth-session');
    assert.equal(events()[0].source.name, '/activity-http');
    assert.equal(events()[1].actor.type, 'apiKey');
    assert.equal(events()[1].source.type, 'apiFunction');
    assert.equal(events()[1].source.name, 'create');
    assert.ok(events()[0].requestId && events()[1].requestId);
    assert.notEqual(events()[0].requestId, events()[1].requestId);
});

test('excluded name fields and nested operation expressions cannot expose sensitive values', async t => {
    const { Post, events } = fixture(t);
    const row = Object.assign(new Post(), { title: 'public', hidden: 'hidden-secret', password: 'password-secret', private: { note: 'note-secret' },
        __dataActivity: { nameFields: ['title', 'hidden', 'password', 'private.note'], excludeFields: ['private.note'] } });
    await row.save();
    assert.equal(events()[0].recordName, 'public');
    await DataActivity.operation({ model: Post, action: 'save' }, 'test.pipeline', { $expr: { $eq: ['$password', 'expression-secret'] } },
        [{ $set: { 'private.note': 'pipeline-secret', title: 'ok' } }], async () => ({ matchedCount: 1 }));
    assert.equal(JSON.stringify(events()).includes('secret'), false);
    assert.equal(events()[1].operation.filter.$expr, '[omitted expression]');
});

test('direct DataBuilder handlers inherit request identity, form source and operation correlation', async t => {
    const { Post, db, events } = fixture(t);
    class Other extends Model { __table = 'other'; }
    Post.__schema.saveHandler = async data => {
        await new Other().save();
        return { id: (await Object.assign(new Post(), data).save())._id };
    };
    const builder = new DataBuilder().registerModelType('posts', Post);
    await builder.save(db(), {
        auth: { user: {}, session: { subject: 'form-user', id: 'form-session', issuer: 'app' } },
        body: { __builder_type: 'posts', __builder_id: 'new', data: { title: 'target' } },
    });
    assert.equal(events().length, 2);
    for (const event of events()) {
        assert.equal(event.actor.id, 'form-user');
        assert.equal(event.session.id, 'form-session');
        assert.equal(event.source.type, 'databuilder');
        assert.equal(event.source.name, 'posts');
    }
    assert.equal(events()[0].operationId, events()[1].operationId);
    assert.equal(events()[0].requestId, events()[1].requestId);
});

test('before/after form hooks retain request identity even when target activity is disabled', async t => {
    const { Post, db, events } = fixture(t);
    class Other extends Model { __table = 'other'; }
    Post.__schema.beforeSave = async () => { await new Other().save(); };
    Post.__schema.afterSave = async () => { await new Other().save(); };
    const builder = new DataBuilder().registerModelType('posts', Post);
    builder.getType('posts').dataActivity = false;
    await builder.save(db(), {
        auth: { user: {}, session: { subject: 'hook-user', id: 'hook-session', issuer: 'app' } },
        body: { __builder_type: 'posts', __builder_id: 'new', data: { title: 'excluded target' } },
    });
    assert.equal(events().length, 2);
    assert.ok(events().every(event => event.collection === 'other' && event.actor.id === 'hook-user' && event.source.name === 'posts'));
    assert.equal(events()[0].requestId, events()[1].requestId);
});

test('a later asynchronous write is not swallowed by an already completed form operation', async t => {
    const { Post, db, events } = fixture(t);
    db().table('posts').push({ _id: 'p', title: 'before' });
    let release, delayed;
    const gate = new Promise(resolve => { release = resolve; });
    Post.__schema.saveHandler = async data => {
        const row = await Object.assign(new Post(), data).save();
        delayed = gate.then(() => row.update({ title: 'later change' }));
        return { id: row._id };
    };
    const builder = new DataBuilder().registerModelType('posts', Post);
    await builder.save(db(), { body: { __builder_type: 'posts', __builder_id: 'p', data: { title: 'form change' } } });
    release();
    await delayed;
    assert.equal(events().length, 2);
    assert.deepEqual(events().map(event => event.recordName), ['form change', 'later change']);
});

test('application context fields are opt-in snapshots and cannot override core event fields', async t => {
    const { Post, events, config } = fixture(t);
    config.contextFields = ['_user', '_env', '_env_user', 'actor', '_id', '__proto__', 'password'];
    const fields = { _user: 'user-id', _env: 'environment-id', _env_user: null, actor: { type: 'system' },
        _id: 'forged', password: 'never-copy', undeclared: 'never-copy' };
    await DataActivity.withContext({ actor: { type: 'user', id: 'real-user' }, fields }, () => new Post().save());
    fields._user = 'changed-afterwards';
    assert.equal(events()[0]._user, 'user-id');
    assert.equal(events()[0]._env, 'environment-id');
    assert.equal(events()[0]._env_user, null);
    assert.equal(events()[0].actor.id, 'real-user');
    assert.notEqual(events()[0]._id, 'forged');
    assert.equal(events()[0].fields, undefined);
    assert.equal(JSON.stringify(events()).includes('never-copy'), false);
    delete config.contextFields;
    await DataActivity.withContext({ fields }, () => new Post().save());
    assert.equal(events()[1]._user, undefined);
});

test('activity targets use context, form, model and global defaults independently of actor and collection', async t => {
    const { Post, events, config, db } = fixture(t);
    await new Post().save();
    assert.equal(events()[0].target, 'user');
    config.target = 'global';
    await new Post().save();
    const row = new Post();
    row.__dataActivity.target = 'model';
    await row.save();
    await DataActivity.track({ model: row, action: 'save', setting: { target: 'form' } }, () => row.update({ title: 'form update' }));
    await DataActivity.withContext({ target: 'customers', actor: { type: 'apiKey', id: 'key' } }, () =>
        DataActivity.track({ model: row, action: 'save', setting: { target: 'form' } }, () => row.update({ title: 'context update' })));
    assert.deepEqual(events().map(event => event.target), ['user', 'global', 'model', 'form', 'customers']);
    assert.equal(events()[4].actor.type, 'apiKey');
    assert.equal(events()[4].collection, 'posts');
    assert.equal(db().table('posts').some(row => 'target' in row), false);

    config.resolveContext = () => ({ target: 'resolved' });
    await DataActivity.withContext({ target: 'customers' }, () => new Post().save());
    assert.equal(events()[5].target, 'resolved');
});

test('activity targets remain isolated across concurrent scopes and cannot be replaced by custom fields', async t => {
    const { Post, events, config } = fixture(t);
    config.contextFields = ['target'];
    await Promise.all(['customers', 'user'].map(target => DataActivity.withContext({ target, fields: { target: 'forged' } }, async () => {
        await new Promise(resolve => setImmediate(resolve));
        await DataActivity.operation({ model: new Post(), action: 'save' }, 'updateManyWhere', {}, {}, async () => ({ modifiedCount: 1 }));
    })));
    assert.deepEqual(events().map(event => event.target).sort(), ['customers', 'user']);
    await new Post().save();
    assert.equal(events()[2].target, 'user');
});

test('nested writes share the first baseline once and still read the final persisted state', async t => {
    const { Post, db, events } = fixture(t);
    db().table('posts').push({ _id: 'p', title: 'before' });
    const row = Object.assign(new Post(), { _id: 'p' });
    await DataActivity.track({ model: row, action: 'save' }, async () => {
        await row.update({ title: 'nested' });
        // A custom handler can still change persisted values after its nested Model call.
        await db().collection('posts').updateOne({ _id: 'p' }, { $set: { title: 'final' } });
    });
    assert.equal(db().reads.get('posts'), 3); // Previously 4: shared baseline, nested result, final result.
    assert.equal(events().length, 1);
    assert.deepEqual(events()[0].changes, [{ path: ['title'], kind: 'replace', before: 'before', after: 'final' }]);
});

test('siblings do not reuse an earlier baseline and committed writes survive an outer failure', async t => {
    const { Post, db, events } = fixture(t);
    db().table('posts').push({ _id: 'p', title: 'before' });
    const row = Object.assign(new Post(), { _id: 'p' });
    await assert.rejects(DataActivity.track({ model: row, action: 'save' }, async () => {
        await row.update({ title: 'first' });
        await row.update({ title: 'second' });
        throw Error('after writes');
    }), /after writes/);
    assert.deepEqual(events().map(event => event.changes[0].before), ['before', 'first']);
    assert.deepEqual(events().map(event => event.changes[0].after), ['first', 'second']);
});

test('snapshot reuse never crosses differing exclusions or connection scopes', async t => {
    const { Post, db, events } = fixture(t);
    db().table('posts').push({ _id: 'p', title: 'before' });
    const row = Object.assign(new Post(), { _id: 'p' });
    await DataActivity.track({ model: row, action: 'save', setting: { excludeFields: ['title'] } }, () => row.update({ title: 'after' }));
    assert.equal(db().reads.get('posts'), 4);
    assert.equal(events().length, 0); // Outer form exclusion applies to its target record.
    db('tenant').table('posts').push({ _id: 'p', title: 'tenant' });
    await DataActivity.track({ model: row, action: 'save' }, () => Object.assign(new Post(), { _id: 'p', __connection: 'tenant' }).update({ title: 'changed' }));
    assert.equal(db('tenant').reads.get('posts'), 2);
    assert.equal(events('tenant')[0].changes[0].before, 'tenant');
});

test('oversized snapshots retain identity and explicit metadata without copying large fields', async t => {
    const { Post, db, events, config, errors } = fixture(t);
    config.maxSnapshotBytes = 1024;
    db().table('posts').push({ _id: 'p', title: 'before', body: 'x'.repeat(500000) });
    await DataActivity.withContext({ actor: { type: 'user', id: 'manager' }, target: 'customers' }, () =>
        Object.assign(new Post(), { _id: 'p' }).update({ title: 'after' }));
    const event = events()[0];
    assert.equal(event.action, 'update');
    assert.equal(event.recordId, 'p');
    assert.equal(event.actor.id, 'manager');
    assert.equal(event.target, 'customers');
    assert.equal(event.truncation.reason, 'snapshotLimit');
    assert.equal(event.changes, undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(event)) < 4096);
    assert.deepEqual(errors, []);
});

test('change count and event byte limits omit complete diffs instead of storing invalid patches', async t => {
    const { Post, db, events, config } = fixture(t);
    config.maxChanges = 1;
    db().table('posts').push({ _id: 'p', a: 1, b: 1 });
    const row = Object.assign(new Post(), { _id: 'p' });
    await row.update({ a: 2, b: 2 });
    assert.equal(events()[0].truncation.reason, 'changesLimit');
    assert.equal(events()[0].changes, undefined);
    config.maxChanges = 100;
    config.maxEventBytes = 4096;
    await row.update({ body: '😀'.repeat(4000) });
    assert.equal(events()[1].truncation.reason, 'eventLimit');
    assert.equal(events()[1].changes, undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(events()[1])) < 4096);
});

test('operation limits preserve results, counts and identity while omitting large filters and updates', async t => {
    const { Post, events, config, errors } = fixture(t);
    config.maxSnapshotBytes = 1024;
    const result = { modifiedCount: 123 };
    assert.equal(await DataActivity.operation({ model: new Post(), action: 'save' }, 'updateManyWhere', {},
        { $set: { text: 'x'.repeat(500000) } }, async () => result), result);
    assert.equal(events()[0].operation.result.modifiedCount, 123);
    assert.equal(events()[0].operation.filter, null);
    assert.equal(events()[0].operation.update, undefined);
    assert.equal(events()[0].truncation.reason, 'snapshotLimit');
    assert.deepEqual(errors, []);
});

test('deep documents stop capture work at a bounded depth and excluded large secrets consume no snapshot budget', async t => {
    const { Post, db, events, config } = fixture(t);
    config.maxSnapshotBytes = 1024;
    let deep = { leaf: true };
    for (let i = 0; i < 50; i++) deep = { next: deep };
    db().table('posts').push({ _id: 'p', deep });
    await Object.assign(new Post(), { _id: 'p' }).update({ title: 'deep' });
    assert.equal(events()[0].truncation.reason, 'snapshotLimit');
    db().table('posts').push({ _id: 's', password: 'secret'.repeat(100000), title: 'before' });
    await Object.assign(new Post(), { _id: 's' }).update({ title: 'after' });
    assert.equal(events()[1].truncation, undefined);
    assert.equal(events()[1].changes[0].after, 'after');
});

test('long text bypasses character diff and oversized custom metadata cannot exceed the event cap', async t => {
    const { Post, db, events, config, errors } = fixture(t);
    config.maxTextDiffLength = 256;
    db().table('posts').push({ _id: 'p', body: 'a'.repeat(2000) });
    await Object.assign(new Post(), { _id: 'p' }).update({ body: 'b'.repeat(2000) });
    assert.equal(events()[0].changes[0].kind, 'replace');
    config.maxEventBytes = 4096;
    config.contextFields = ['extra'];
    await DataActivity.withContext({ fields: { extra: 'x'.repeat(1000000) } }, () => new Post().save());
    assert.equal(db().table('posts').length, 2);
    assert.equal(events().length, 1);
    assert.equal(errors.length, 1);
});

test('database snapshot adapters can report existence without transferring oversized documents', async t => {
    const { Post, db, events, config, errors } = fixture(t);
    db().table('posts').push({ _id: 'p', title: 'before' });
    const reads = [];
    config.readSnapshot = async input => {
        reads.push(input);
        return { exists: db().table('posts').some(row => row._id === input.id), limited: true };
    };
    const row = Object.assign(new Post(), { _id: 'p' });
    await row.update({ title: 'after' });
    assert.equal(events()[0].action, 'update');
    assert.equal(events()[0].truncation.reason, 'snapshotLimit');
    assert.equal(reads.length, 2);
    assert.equal(reads[0].maxBytes, 256 * 1024);
    assert.equal(reads[0].collection, 'posts');
    await row.delete();
    assert.equal(events()[1].action, 'delete');
    assert.equal(events()[1].recordId, 'p');
    assert.deepEqual(errors, []);
});

test('explicit custom snapshot loaders retain precedence over the application adapter', async t => {
    const { Post, events, config } = fixture(t);
    config.readSnapshot = async () => { throw Error('Must use custom loader'); };
    let data = { _id: 'p', title: 'before' };
    await DataActivity.track({ model: new Post(), id: () => 'p', action: 'save', load: async () => data }, async () => {
        data = { _id: 'p', title: 'after' };
    });
    assert.equal(events().length, 1);
    assert.equal(events()[0].changes[0].after, 'after');
});

test('driver model instrumentation captures overrides once while retaining return values and opt-out', async t => {
    const { Post, db, events } = fixture(t);
    class DriverPost extends Post {
        async save() {
            const result = await db().collection('posts').insertOne(this.getModelData());
            this._id = result.insertedId;
            return this;
        }
        async update(data) { return db().collection('posts').updateOne({ _id: this._id }, { $set: data }); }
    }
    DataActivity.instrumentModel(DriverPost);
    DataActivity.instrumentModel(DriverPost);
    const row = new DriverPost();
    assert.equal(await row.save(), row);
    assert.deepEqual(await row.update({ title: 'changed' }), { matchedCount: 1, modifiedCount: 1 });
    assert.deepEqual(events().map(event => event.action), ['create', 'update']);
    row.__dataActivity = false;
    await row.update({ title: 'excluded' });
    assert.equal(events().length, 2);
});

test('agent provenance preserves the authenticated principal, bounds metadata and survives nested form sources', async t => {
    const { Post, events, config, errors } = fixture(t);
    config.contextFields = ['_user', '_env', '_env_user', 'execution'];
    config.resolveContext = req => ({ actor: { type: 'apiKey', id: req.apiKey.id }, apiKey: req.apiKey,
        user: { id: 'owner' }, session: { id: 'session' }, fields: { _user: 'owner', _env: 'tenant', _env_user: 'membership', execution: 'forged' } });
    await DataActivity.withRequest({ apiKey: { id: 'key', secret: 'SECRET' } }, () => DataActivity.withContext({
        execution: { type: 'agent', via: 'mcp' }, agent: { name: 'assistant', runId: 'run', evidence: 'runtime', secret: 'SECRET' },
        conversation: { key: 'chat' }, ai: { platform: 'webframez-ai', provider: 'openai', model: 'llm', prompt: 'SECRET' },
        tool: { name: 'x'.repeat(1000), callId: 'call', arguments: { secret: 'SECRET' } }, apiFunction: { scope: 'billing', name: 'save' },
    }, () => DataActivity.withContext({ source: { type: 'databuilder' } }, () => Object.assign(new Post(), { title: 'saved' }).save())));
    const event = events()[0];
    assert.deepEqual(event.execution, { type: 'agent', via: 'mcp' });
    assert.equal(event.actor.type, 'apiKey'); assert.equal(event.apiKey.id, 'key');
    assert.equal(event.user.id, 'owner'); assert.equal(event.session.id, 'session');
    assert.deepEqual([event._user, event._env, event._env_user], ['owner', 'tenant', 'membership']);
    assert.equal(event.model, 'Post'); assert.equal(event.ai.model, 'llm');
    assert.equal(event.source.type, 'databuilder'); assert.deepEqual(event.apiFunction, { scope: 'billing', name: 'save' });
    assert.equal(event.tool.name.length, 256); assert.doesNotMatch(JSON.stringify(event), /SECRET|forged/);
    assert.deepEqual(errors, []);
});

test('parallel agent and direct user writes keep separate provenance; request payload cannot forge it', async t => {
    const { Post, events } = fixture(t);
    await Promise.all(['one', 'two'].map((name, i) => DataActivity.withContext({
        execution: { type: 'agent', via: 'agent' }, agent: { name }, conversation: { key: name },
    }, async () => {
        await new Promise(resolve => setTimeout(resolve, i ? 1 : 8));
        await Object.assign(new Post(), { title: name }).save();
    })));
    await DataActivity.withRequest({ auth: { session: { id: 'session', subject: 'human' } },
        body: { execution: { type: 'agent' }, agent: { name: 'forged' } }, _meta: { agent: 'forged' } },
        () => Object.assign(new Post(), { title: 'human' }).save());
    for (const event of events().slice(0, 2)) {
        assert.equal(event.agent.name, event.recordName); assert.equal(event.conversation.key, event.recordName);
    }
    assert.equal(events()[2].execution.type, 'user'); assert.equal(events()[2].agent, undefined);
});

test('queued work carries bounded provenance without auth data and records the executing job, including child jobs', async t => {
    const { QueueExecutionContext } = require('../dist');
    const { Post, events } = fixture(t);
    const captured = DataActivity.withContext({ execution: { type: 'agent', via: 'mcp' }, agent: { name: 'assistant' },
        conversation: { key: 'chat' }, ai: { model: 'llm' }, tool: { name: 'save' }, apiFunction: { scope: 'billing', name: 'save' },
        user: { id: 'SECRET_USER' }, session: { id: 'SECRET_SESSION' }, fields: { _env: 'SECRET_TENANT' }, queueJob: { id: 'parent' },
    }, () => QueueExecutionContext.capture());
    assert.doesNotMatch(JSON.stringify(captured), /SECRET|parent/);
    for (const id of ['worker-job', 'child-job']) await ErrorHandler.withContext({ job: { id, jobclass: 'Import', worker: 'w', attempt: 2 } },
        () => QueueExecutionContext.run(captured, () => Object.assign(new Post(), { title: id }).save()));
    for (const event of events()) {
        assert.equal(event.queueJob.id, event.recordName); assert.equal(event.queueJob.attempt, 2);
        assert.equal(event.agent.name, 'assistant'); assert.equal(event.execution.type, 'agent'); assert.equal(event.actor.type, 'unknown');
        assert.equal(event.apiFunction.scope, 'billing'); assert.equal(event.user, undefined); assert.equal(event.session, undefined);
    }
    await ErrorHandler.withContext({ job: { id: 'cron', jobclass: 'Import' } }, () => Object.assign(new Post(), { title: 'cron' }).save());
    assert.deepEqual(events()[2].execution, { type: 'system', via: 'job' });
    assert.equal(events()[2].agent, undefined); assert.equal(QueueExecutionContext.capture(), undefined);
});

test('agent context adds no snapshot reads and disabled logging remains free of activity writes', async t => {
    const { Post, db, events } = fixture(t, { enabled: false });
    await DataActivity.withContext({ execution: { type: 'agent', via: 'mcp' }, agent: { name: 'bot' } },
        () => Object.assign(new Post(), { title: 'untracked' }).save());
    assert.equal(db().reads.size, 0); assert.equal(events().length, 0);
});

test('HTTP ApiFunctions store the configured scope key and retain it across nested DataBuilder source contexts', async t => {
    const { ApiFunction, ApiScope, ApiScopeRegistry, Request, Response } = require('../dist');
    const { Post, events } = fixture(t);
    class Save extends ApiFunction {
        key = 'save'; params = {}; requestMethod = 'POST';
        async handle() {
            await DataActivity.withContext({ source: { type: 'databuilder' } }, () => Object.assign(new Post(), { title: 'HTTP' }).save());
            return { ok: true };
        }
    }
    class BillingScope extends ApiScope { key = 'billing'; functions = [Save]; }
    const request = Object.assign(new Request(), { method: 'POST', body: {}, auth: { session: { subject: 'user', id: 'session' } } });
    await ApiScopeRegistry.handleHttpFunction({ scopeClass: BillingScope }, Save, request, new Response({ mode: 'ai-agent' }));
    assert.equal(events().length, 1);
    assert.deepEqual(events()[0].apiFunction, { scope: 'billing', name: 'save' });
    assert.equal(events()[0].source.type, 'databuilder'); assert.equal(events()[0].execution.type, 'user');
});

test('model AI guidance is bounded server metadata and never persisted with business data', async t => {
    const { modelAiContext } = require('../dist');
    const { Post, db } = fixture(t);
    const row = Object.assign(new Post(), { title: 'Event', __ai: { instructions: 'x'.repeat(3000), botContext: { instructions: 'Compare dates' } } });
    assert.equal(modelAiContext(row).instructions.length, 2000);
    await row.save();
    assert.equal(db().table('posts')[0].__ai, undefined);
    class Disabled extends Post { __ai = { instructions: 'Description', botContext: false }; }
    assert.equal(modelAiContext(Disabled).botContext, false);
    assert.equal(modelAiContext(Disabled).recordContext, false);
    class Explicit extends Post { __ai = { recordContext: true }; }
    assert.equal(modelAiContext(Explicit).recordContext, true);
    assert.equal(modelAiContext({ __ai: { recordContext: 'true' } }).recordContext, false);
});

test('single conditional writes use only proven IDs, never bulk filters or unsuccessful operations', async t => {
    const { Post, events, db } = fixture(t);
    const record = new Post();
    const update = (filter, result, method = 'updateOneWhere') => DataActivity.operation({ model: record, action: 'save' },
        method, filter, { $set: { title: 'value' } }, async () => result);
    const success = { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    const id = { _bsontype: 'ObjectId', toHexString: () => '0123456789abcdef01234567', toString() { return this.toHexString(); } };
    assert.equal(await update({ _id: id, active: true }, success), success);
    await update({ _id: { $eq: 'single' } }, { deletedCount: 1 }, 'deleteOneWhere');
    await update({ _id: 0 }, success);
    await update({ _id: 'same' }, { ...success, modifiedCount: 0 });
    await update({ _id: 'false' }, { ...success, acknowledged: false });
    await update({ _id: { $in: ['single'] } }, success);
    await update({ _id: 'many' }, success, 'updateManyWhere');
    await update({ _id: 'other' }, { upsertedId: 'new', upsertedCount: 1 });
    record.__primaryKey = 'key';
    await update({ key: 'custom' }, success);
    assert.deepEqual(events().map(row => row.recordId), [String(id), 'single', '0', undefined, undefined, undefined, undefined, 'new', 'custom']);
    assert.equal(db().reads.size, 0);
});

test('overlapping requests for one record omit uncertain changes, names and stale baselines', async t => {
    const { Post, db, events } = fixture(t);
    const table = db().table('posts');
    table.push({ _id: 'one', title: 'old' }, { _id: 'two', title: 'old' });
    let signal, resume;
    const committed = new Promise(resolve => { signal = resolve; });
    const pause = new Promise(resolve => { resume = resolve; });
    const write = (id, value, wait = false) => DataActivity.withContext({ user: { id: value } }, () =>
        DataActivity.track({ model: Post, action: 'save', id: () => id }, async () => {
            await db().collection('posts').updateOne({ _id: id }, { $set: { title: value } });
            if (wait) { signal(); await pause; }
        }));
    const first = write('one', 'A', true);
    await committed;
    await write('one', 'B');
    await write('two', 'C');
    resume();
    await first;
    for (const event of events().filter(row => row.recordId === 'one')) {
        assert.equal(event.truncation.reason, 'concurrentWrite');
        assert.equal(event.changes, undefined);
        assert.equal(event.recordName, undefined);
        assert.equal(event.previousRecordName, undefined);
    }
    assert.deepEqual(events().map(event => event.user.id), ['B', 'C', 'A']);
    assert.equal(events()[1].changes[0].after, 'C');
    await write('one', 'D');
    assert.equal(events()[3].changes[0].before, 'B');
    assert.equal(events()[3].changes[0].after, 'D');
});

test('Model rejects a post-image changed by another writer even outside the activity scope', async t => {
    const { Post, db, events } = fixture(t);
    db().table('posts').push({ _id: 'one', title: 'old' });
    const execute = DBConnection.execute;
    t.mock.method(DBConnection, 'execute', async command => {
        const status = await execute(command);
        db().table('posts')[0].title = 'outside';
        return status;
    });
    await Object.assign(new Post(), { _id: 'one' }).update({ title: 'first' });
    assert.equal(events()[0].truncation.reason, 'concurrentWrite');
    assert.equal(JSON.stringify(events()).includes('outside'), false);
});

test('DataBuilder compares raw snapshots for transformed forms using bounded adapter and correct key mode', async t => {
    const { Post, db, events, config, errors } = fixture(t);
    db().table('posts').push({ _id: 'one', title: 'first', groups: ['visible', 'hidden'] });
    const reads = [];
    config.readSnapshot = async input => {
        reads.push(input);
        return { exists: true, data: db().table('posts')[0] };
    };
    delete Post.__schema.fields.body;
    Post.__schema.getAggregation = stages => [...stages, { $project: { title: 1, virtual: 1, groups: 1 } }];
    Post.__schema.beforeSave = element => { delete element.virtual; delete element.groups; };
    const builder = new DataBuilder().registerModelType('posts', Post);
    const collection = db().collection('posts');
    t.mock.method(db(), 'collection', name => name === 'posts' ? { ...collection,
        aggregate: () => ({ toArray: async () => [{ _id: 'one', title: 'first', virtual: 'display only', groups: ['visible'] }] }),
        findOne: async () => { throw Error('unbounded snapshot attempted'); },
    } : { insertOne: async row => events().push(row) });
    await builder.save(db(), { body: { __builder_type: 'posts', __builder_id: 'one', data: { title: 'updated' } } });
    assert.deepEqual(errors, []);
    assert.deepEqual(reads.map(read => [read.id, read.primaryKeyPlain, read.maxBytes]), [['one', true, 262144], ['one', true, 262144]]);
    assert.deepEqual(events()[0].changes.map(change => change.path), [['title']]);
    assert.equal(events()[0].changes[0].before, 'first');
    assert.equal(events()[0].changes[0].after, 'updated');
});

test('one text search budget spans all fields and excess payload stops diffing early', async t => {
    const { Post, db, events } = fixture(t);
    const fields = word => Object.fromEntries(Array.from({ length: 80 }, (_, i) => ['field' + i, word.repeat(184)]));
    db().table('posts').push({ _id: 'one', ...fields('alpha-') });
    const row = Object.assign(new Post(), { _id: 'one' });
    await row.update(fields('bravo+'));
    assert.equal(events()[0].truncation.reason, 'eventLimit');
    assert.equal(events()[0].changes, undefined);
    await row.update({ field0: 'alpha-'.repeat(184), field1: '😀'.repeat(550) });
    assert.equal(events()[1].changes.length, 2);
    for (const change of events()[1].changes) {
        const result = applyDataActivityTextPatch('bravo+'.repeat(184), change.patch);
        assert.equal(result, db().table('posts')[0][change.path[0]]);
        assert.equal(applyDataActivityTextPatch(result, change.patch, true), 'bravo+'.repeat(184));
    }
});

test('revision checks preserve confirmed changes while stale post-images are omitted', async t => {
    const { Post, db, events } = fixture(t);
    const record = { _id: 'p', title: 'old', __builder: { revision: 'r1' } };
    db().table('posts').push(record);
    const write = async (revision, persisted) => DataActivity.track({
        model: Post, action: 'save', id: () => 'p', revision,
    }, async () => { record.title = persisted; record.__builder.revision = persisted; });
    await write('r2', 'r2');
    assert.equal(events()[0].changes[0].after, 'r2');
    await write('r3', 'r4');
    assert.equal(events()[1].truncation.reason, 'concurrentWrite');
    assert.equal(events()[1].recordName, undefined);
});

test('metrics count only committed events, truncations and capture failures', async t => {
    const { Post, config, db } = fixture(t);
    config.maxChanges = 1;
    const before = DataActivity.statistics();
    const row = await Object.assign(new Post(), { title: 'test' }).save();
    await row.update({ a: true, b: true });
    config.resolveContext = () => { throw Error('private'); };
    await row.update({ title: 'still saved' });
    const after = DataActivity.statistics();
    assert.equal(after.written - before.written, 2);
    assert.equal(after.changesLimit - before.changesLimit, 1);
    assert.equal(after.failed - before.failed, 1);
    assert.equal(db().table('posts')[0].title, 'still saved');
    after.failed = 0;
    assert.equal(DataActivity.statistics().failed, before.failed + 1);
});

test('read-only archive planning limits scans before the date filter, advances past empty pages and rejects invalid input', async t => {
    const until = new Date('2025-01-01T00:00:00Z');
    const id = '0'.repeat(23) + '1';
    const calls = [];
    t.mock.method(DataActivityEntry, 'objectId', async value => value);
    t.mock.method(DataActivityEntry, 'aggregate', async (stages, options) => {
        calls.push(stages);
        assert.equal(options.allowDiskUse, false);
        assert.ok(options.maxTimeMS <= 5000);
        const row = { _id: { _bsontype: 'ObjectId', toString: () => id }, eligible: false, bytes: 42 };
        return calls.length === 1 ? [row, row] : [{ ...row, eligible: true }];
    });
    for (const options of [{ limit: 5001 }, { limit: 0 }, { afterId: 'invalid' }]) await assert.rejects(DataActivityEntry.archivePlan(until, options));
    await assert.rejects(DataActivityEntry.archivePlan(new Date(NaN)));
    assert.equal(calls.length, 0);
    const first = await DataActivityEntry.archivePlan(until, { limit: 1 });
    assert.deepEqual(first, { examined: 1, eligible: 0, bytes: 0, nextId: id });
    assert.deepEqual(await DataActivityEntry.archivePlan(until, { afterId: first.nextId }), { examined: 1, eligible: 1, bytes: 42, nextId: null });
    assert.deepEqual(calls[0].slice(0, 2), [{ $sort: { _id: 1 } }, { $limit: 2 }]);
    assert.deepEqual(calls[1][0], { $match: { _id: { $gt: id } } });
    assert.ok(!/\$(out|merge|lookup)/.test(JSON.stringify(calls)));
});

test('tenant filtering without a projection reuses the form baseline', async t => {
    const { Post, db, events, config, errors } = fixture(t);
    db().table('posts').push({ _id: 'p', tenant: 'demo', title: 'old', body: 'text' });
    Post.__schema.getAggregation = stages => [...stages, { $match: { tenant: 'demo' } }, { $limit: 1 }];
    const reads = [];
    config.readSnapshot = async input => {
        reads.push(input.id);
        return { exists: true, data: db().table('posts')[0] };
    };
    const builder = new DataBuilder().registerModelType('posts', Post);
    await builder.save(db(), { body: { __builder_type: 'posts', __builder_id: 'p', data: { title: 'new', body: 'text' } } });
    assert.deepEqual(errors, []);
    assert.deepEqual(reads, ['p']);
    assert.deepEqual(events()[0].changes, [{ path: ['title'], kind: 'replace', before: 'old', after: 'new' }]);
});

test('capture policies skip snapshots or discard sanitized events without affecting writes', async t => {
    const { Post, db, events, errors } = fixture(t, {
        enabled: true,
        shouldTrack: (collection, source, model) => model === Post && !(collection === 'posts' && source?.name === 'heartbeat'),
        shouldRecord: (event, model) => model === Post && (event.action !== 'update' || event.changes.some(change => change.path[0] !== 'seen')),
    });
    const row = await DataActivity.withContext({ source: { type: 'http', name: 'heartbeat' } },
        () => Object.assign(new Post(), { title: 'First' }).save());
    assert.equal(db().reads.size, 0);
    await row.update({ seen: 1 });
    assert.equal(db().table('posts')[0].seen, 1);
    assert.equal(events().length, 0);
    await row.update({ seen: 2, title: 'Second' });
    assert.equal(events().length, 1);
    assert.equal(events()[0].recordName, 'Second');
    assert.deepEqual(errors, []);
});
