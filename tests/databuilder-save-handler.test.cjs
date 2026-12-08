const assert = require("node:assert/strict");
const test = require("node:test");
const { DataBuilder, Field } = require("../dist");

function setup(handler) {
    let writes = 0, after = 0;
    class Record {}
    Record.__table = "records";
    Record.__schema = { primaryKeyPlain: true,
        beforeSave: async (value, req) => { assert.equal(req.dataBuilderSaveHandlerSupported, true); },
        saveHandler: handler, afterSave: async () => { after++; },
    };
    Field({ type: "string", required: true })(Record.prototype, "name");
    const builder = new DataBuilder().registerModelType("records", Record);
    const db = { collection: () => ({ aggregate: () => ({ toArray: async () => [{ _id: "item", name: "before" }] }), updateOne: async () => { writes++; return { matchedCount: 1 }; } }) };
    const req = { body: { __builder_type: "records", __builder_id: "item", data: { name: "after" } } };
    return { run: () => builder.save(db, req), counts: () => ({ writes, after }) };
}

test("atomic save handler replaces the default write and preserves validation/lifecycle", async () => {
    const fixture = setup(async value => { assert.equal(value.name, "after"); return { id: value._id }; });
    assert.equal((await fixture.run()).data._id, "item");
    assert.deepEqual(fixture.counts(), { writes: 0, after: 1 });
});
test("null handler result retains standard persistence; rejection never runs a second write", async () => {
    const normal = setup(async () => null);
    await normal.run();
    assert.deepEqual(normal.counts(), { writes: 1, after: 1 });
    const conflict = setup(async () => { throw new Error("conflict"); });
    await assert.rejects(conflict.run(), /conflict/);
    assert.deepEqual(conflict.counts(), { writes: 0, after: 0 });
});
