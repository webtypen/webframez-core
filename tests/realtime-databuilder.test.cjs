const test = require("node:test");
const assert = require("node:assert/strict");
const {
    DBConnection, Request, Response, Router, dispatchDataBuilder, resolveDataBuilderCollaboration,
    DataBuilder, ModelForm, Forms, Field,
} = require("../dist");
const { dataBuilderRoute } = require("../dist/DataBuilder/DataBuilderRoute");
const { database } = require("../test-support/auth-store.cjs");

function fixture(t) {
    const db = database();
    const rows = db.collection("people");
    db.tables.get("people").set("one", {
        _id: "one", tenant: "A", name: "Ada", account: "private", secret: "password",
        note: "internal", readonly: "server", preferences: { language: "de", token: "hidden" },
        tags: [{ label: "customer" }], items: [{ label: "one", private: "excluded" }],
    });
    const collection = {
        ...rows,
        aggregate(stages) {
            return rows.find({ $and: stages.map(stage => stage.$match) });
        },
        async insertOne(document) {
            return rows.insertOne({ ...document, _id: "two" });
        },
        async deleteOne(filter) {
            const row = await rows.findOne(filter);
            return { deletedCount: row && db.tables.get("people").delete(row._id) ? 1 : 0 };
        },
    };
    t.mock.method(DBConnection, "getDocumentStore", async () => ({ collection: () => collection }));
    const events = [];
    const fields = {
        name: { type: "string", required: true },
        account: { type: "string", collaboration: false },
        secret: { type: "password" },
        note: { type: "string" },
        readonly: { type: "string", disabled: async () => true },
        preferences: { type: "object", schema: { language: { type: "string" }, token: { type: "secure" } } },
        tags: { type: "array", schema: { label: { type: "string" } } },
        items: { type: "array", schema: { label: { type: "string" }, private: { type: "string", collaboration: false } } },
    };
    const schema = {
        version: "3", collection: "people", fields, primaryKeyPlain: true,
        getAggregation: (stages, req) => [...stages, { $match: { tenant: req.tenant } }],
        beforeSave: value => { value.tenant = "A"; events.push("before"); },
        afterSave: () => { events.push("after"); },
        afterDelete: () => { events.push("deleted"); },
        newDataHandler: () => ({ name: "new", secret: "hidden" }),
    };
    const type = {
        key: "people", schema,
        forms: { main: { fields: Object.keys(fields).filter(key => key !== "note").map(field => ({ field })), onSaveRedirect: () => "/people" } },
    };
    const options = { types: [type], revisioned: true };
    const request = (action, data = {}, revision, id = "one") => Object.assign(new Request(), {
        tenant: "A", method: "POST",
        body: { __builder_type: "people", __builder_rest_api: action, __builder_id: id, data, __builder_revision: revision },
    });
    const run = (...args) => dispatchDataBuilder(request(...args), options);
    return { events, rows, type, options, request, run };
}

test("shares eligible bindings, filters legacy details, preserves private values on guarded full save", async t => {
    const { request, options, run, rows, events } = fixture(t);
    const access = await resolveDataBuilderCollaboration(request("details"), options);
    assert.deepEqual(access, {
        revisioned: true, revision: "0", fields: {
            name: { type: "string" },
            preferences: { type: "object", schema: { language: { type: "string" } } },
            tags: { type: "array", schema: { label: { type: "string" } } },
        },
    });
    const { body: { data, revision } } = await run("details");
    assert.equal(revision, "0");
    assert.deepEqual(data, {
        _id: "one", name: "Ada", account: "private", readonly: "server", preferences: { language: "de" },
        tags: [{ label: "customer" }], items: [{ label: "one", private: "excluded" }],
    });
    const forbidden = await run("save", { ...data, note: "malicious" }, revision);
    assert.ok(forbidden.body.errors.note);
    const invalid = await run("save", { ...data, name: "" }, revision);
    assert.ok(invalid.body.errors.name);
    assert.equal((await run("save", data)).statusCode, 409);
    assert.equal((await run("delete", data)).statusCode, 409);
    assert.deepEqual(events, []);
    const response = await run("save", { ...data, name: "Bob", readonly: "attempt", preferences: { language: "en" } }, revision);
    assert.notEqual(response.body.revision, revision);
    assert.equal(response.body.data.redirect, "/people");
    const updated = await rows.findOne({ _id: "one" });
    assert.equal(updated.name, "Bob");
    assert.equal(updated.__builder.version, "3");
    assert.equal(updated.__builder.revision, response.body.revision);
    assert.equal(updated.readonly, "server");
    assert.equal(updated.note, "internal");
    assert.equal(updated.secret, "password");
    assert.deepEqual(updated.preferences, { language: "en", token: "hidden" });
    assert.equal((await run("delete", data, revision)).statusCode, 409);
    assert.deepEqual(events, ["before", "after"]);
    const deletion = await run("delete", data, response.body.revision);
    assert.equal(deletion.body.status, "success");
    assert.deepEqual(events, ["before", "after", "deleted"]);
    assert.equal((await run("details")).statusCode, 404);
});

test("HTTP and socket race on an unversioned record yields one commit and one conflict", async t => {
    const { request, options, run, type, events } = fixture(t);
    const { body: { data, revision } } = await run("details");
    const pending = [];
    type.schema.beforeSave = () => new Promise(resolve => {
        pending.push(resolve);
        if (pending.length === 2) pending.forEach(release => release());
    });
    const res = new Response();
    const [socket] = await Promise.all([
        run("save", { ...data, name: "socket" }, revision),
        dataBuilderRoute(options)(request("save", { ...data, name: "http" }, revision), res),
    ]);
    assert.deepEqual([socket.statusCode, res.statusCode].sort(), [200, 409]);
    assert.equal((socket.statusCode === 409 ? socket.body : res.content).code, "revision_conflict");
    assert.deepEqual(events, ["after"]);
    const stale = await dispatchDataBuilder(request("save", data, revision), options, { revisioned: false });
    assert.equal(stale.statusCode, 409);
});

test("middleware, record scope and custom persistence cannot be bypassed through dispatch", async t => {
    const { request, options, type, run } = fixture(t);
    const denied = Object.assign(request("details"), { tenant: "B" });
    await assert.rejects(resolveDataBuilderCollaboration(denied, options), { statusCode: 404 });
    assert.equal((await dispatchDataBuilder(denied, options)).statusCode, 404);
    assert.equal((await run("details-newdata", {}, undefined, "new")).body.data.secret, undefined);
    const inserted = await run("save", { name: "new" }, undefined, "new");
    assert.equal(inserted.body.data._id, "two");
    assert.ok(inserted.body.revision);
    assert.equal((await run("datatable")).statusCode, 404);
    const block = t.mock.method(Router, "runMiddleware", async () => { throw Router.createMiddlewareRejectSignal(403, { code: "blocked" }); });
    assert.deepEqual(await run("details"), { statusCode: 403, body: { code: "blocked" } });
    await assert.rejects(resolveDataBuilderCollaboration(request("details"), options), { statusCode: 403 });
    block.mock.restore();
    type.schema.saveHandler = assert.fail;
    assert.equal((await resolveDataBuilderCollaboration(request("details"), options)).revisioned, false);
    assert.equal((await run("save", { name: "new" }, "0")).body.code, "revision_unsupported");
});

test("structured model bindings honor hidden model fields and selection-specific write scope", async t => {
    const { request, rows } = fixture(t);

    class Person {
        __hidden = ["account"];
        static __table = "people";
        static __schema = { primaryKeyPlain: true };
    }

    class Form extends ModelForm {
        layout() {
            return [this.field("name"), this.field("account"), this.field("readonly", { disabled: true })];
        }
    }

    for (const key of ["name", "note", "account", "readonly"]) Field({ type: "string" })(Person.prototype, key);
    Forms(() => [Form])(Person);
    const config = { models: { people: Person } };
    const access = await resolveDataBuilderCollaboration(request("details"), config);
    assert.deepEqual(access.fields, { name: { type: "string" } });
    const { body } = await dispatchDataBuilder(request("details"), config, { revisioned: true });
    assert.deepEqual(body.data, { _id: "one", name: "Ada", readonly: "server" });
    const builder = new DataBuilder(undefined, true).registerModelType("people", Person);
    const result = await builder.save(await DBConnection.getDocumentStore(), request("save", { name: "Carol" }, body.revision));
    assert.equal(result.status, "success");
    assert.equal((await rows.findOne({ _id: "one" })).account, "private");
});

test("guarded custom adapters receive atomic filters, reject conflicts and never fall through", async t => {
    const { request, options, type, run, rows, events } = fixture(t);
    const optional = action => dispatchDataBuilder(request(action), { ...options, revisioned: false }, { revisioned: "if-supported" });
    type.schema.saveHandler = assert.fail;
    type.schema.deleteHandler = assert.fail;
    assert.equal((await optional("details")).body.revision, undefined);
    const seen = [];
    type.schema.revisionAdapter = {
        async save(element, req, guard) {
            seen.push(guard);
            assert.equal(guard.revision, element.__builder.revision);
            assert.equal(guard.expectedRevision, req.body.__builder_revision);
            const { matchedCount } = await rows.updateOne(guard.filter, { $set: element });
            return matchedCount ? { id: element._id } : null;
        },
        async delete(element, req, guard) {
            seen.push(guard);
            return false;
        },
    };
    const { body: { data, revision } } = await optional("details");
    assert.equal(revision, "0");
    assert.equal(data.secret, undefined);
    const schema = (await optional("type")).body.data.schema;
    assert.equal(schema.revisionAdapter, undefined);
    assert.equal(schema.fields.secret, undefined);
    const { body } = await run("save", data, revision);
    assert.equal(body.status, "success");
    assert.equal((await run("delete", data, body.revision)).statusCode, 409);
    assert.equal(seen.length, 2);
    assert.equal(seen[1].filter.$and[1]["__builder.revision"], body.revision);
    type.schema.revisionAdapter.save = async () => null;
    assert.equal((await run("save", data, body.revision)).statusCode, 409);
    assert.equal((await rows.findOne({ _id: "one" })).__builder.revision, body.revision);
    assert.deepEqual(events, ["before", "after", "before"]);
    assert.equal((await resolveDataBuilderCollaboration(request("details", {}, undefined, "new"), options)).revision, "new");
});
