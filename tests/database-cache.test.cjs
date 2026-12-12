const assert = require("node:assert/strict");
const test = require("node:test");
const { Config, DBConnection, Model, QueryBuilder, hasOne, hasMany, hasManyArray } = require("../dist");

function useTestDriver(t, createDriver) {
    const connections = DBConnection.connections;
    DBConnection.connections = {};
    t.after(() => {
        DBConnection.connections = connections;
    });
    t.mock.method(Config, "get", () => ({ defaultConnection: "main" }));
    t.mock.method(DBConnection, "getConnectionDriver", createDriver);
}

test("parallel first reads share one client per resolved connection name", async t => {
    const opened = [];
    useTestDriver(t, name => ({
        async connect() {
            opened.push(name);
            return { name };
        },
    }));

    const [main, same, other, sameOther] = await Promise.all([
        DBConnection.getConnection(),
        DBConnection.getConnection("main"),
        DBConnection.getConnection("other"),
        DBConnection.getConnection("other"),
    ]);

    assert.equal(main, same);
    assert.equal(other, sameOther);
    assert.notEqual(main.client, other.client);
    assert.equal(await DBConnection.getConnection(), main);
    assert.deepEqual(opened, ["main", "other"]);

    delete DBConnection.connections.main;
    assert.notEqual(await DBConnection.getConnection(), main);
    assert.deepEqual(opened, ["main", "other", "main"]);
});

test("a failed connection rejects all waiters and the next call retries", async t => {
    const failure = new Error("offline");
    let attempts = 0;
    useTestDriver(t, () => ({
        async connect() {
            if (++attempts === 1) throw failure;
            return "online";
        },
    }));

    const results = await Promise.allSettled([DBConnection.getConnection(), DBConnection.getConnection("main")]);
    for (const result of results) {
        assert.equal(result.status, "rejected");
        assert.equal(result.reason, failure);
    }
    assert.equal(attempts, 1);
    assert.equal(DBConnection.connections.main, undefined);
    assert.equal((await DBConnection.getConnection()).client, "online");
    assert.equal(attempts, 2);
});

class Child extends Model {
    __table = "children";
}

class Parent extends Model {
    _id = 1;
    childId = 2;
    childIds = [2, 3];
}

hasOne(() => Child, "childId")(Parent.prototype, "child");
hasMany(() => Child, "parentId")(Parent.prototype, "children");
hasManyArray(() => Child, "childIds")(Parent.prototype, "selected");

for (const name of ["child", "children", "selected"]) {
    test(`${name} returns a fresh query builder without reading or replacing cached data`, async t => {
        let reads = 0;
        useTestDriver(t, () => ({
            async connect() {
                return {};
            },

            async handleQueryBuilder(client, query) {
                const row = { _id: 2, read: ++reads };
                return query.mode === "first" ? row : [row];
            },
        }));

        const parent = new Parent();
        const initialQuery = await parent[name]({ query: true });
        const cached = await parent[name]();
        const query = await parent[name]({ query: true });
        assert.ok(query instanceof QueryBuilder);
        assert.notEqual(query, initialQuery);
        assert.deepEqual(query.query, initialQuery.query);
        assert.equal(await parent[name](), cached);
        assert.equal(reads, 1);

        const refreshed = await parent[name]({ force: true });
        assert.notEqual(refreshed, cached);
        assert.equal(await parent[name](), refreshed);
        assert.equal(reads, 2);
    });
}
