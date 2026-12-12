const assert = require("node:assert/strict");
const test = require("node:test");
const { DBConnection, Model } = require("../dist");

class Item extends Model {
    __table = "items";
    __primaryKey = "id";
    __connection = "catalog";
}

function captureWrites(t) {
    const writes = [];
    const driver = {
        async execute(client, operation) {
            writes.push(operation);
            return { matchedCount: 1 };
        },

        async handleQueryBuilder(client, query) {
            writes.push({ type: query.mode, table: query.queryTable, query: query.query });
        },

        onModelSave(model) {
            return model;
        },
    };
    t.mock.method(DBConnection, "getConnection", async name => {
        assert.equal(name, "catalog");
        return { driver };
    });
    return writes;
}

test("zero selects the existing record for model saves, partial updates and deletes", async t => {
    const writes = captureWrites(t);
    const item = new Item();
    item.id = 0;
    item.name = "Original";
    assert.equal(await item.save(), item);
    await item.update({ name: "Changed" });
    assert.equal(await item.delete(), true);
    assert.deepEqual(writes.map(write => write.type), ["updateOne", "updateOne", "deleteOne"]);
    assert.ok(writes.every(write => write.table === "items"));
    assert.deepEqual(writes[0].filter, { id: 0 });
    assert.deepEqual(writes[1].filter, { id: 0 });
    assert.deepEqual(writes[2].query, [{ type: "where", column: "id", operator: "=", value: 0 }]);
});

test("absent or empty primary keys still select insert and prevent updates and deletes", async t => {
    const writes = captureWrites(t);
    for (const id of [undefined, null, ""]) {
        const item = new Item();
        item.id = id;
        await item.save();
        await assert.rejects(item.update({ name: "Changed" }), /Missing primary-key-value/);
        assert.equal(await item.delete(), false);
    }
    assert.deepEqual(writes.map(write => write.type), ["insertOne", "insertOne", "insertOne"]);
});
