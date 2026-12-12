const assert = require("node:assert/strict");
const test = require("node:test");
const { Datatable } = require("../dist/Datatable/Datatable");

test("empty filters leave opt-in search active even without an aggregation", async () => {
    const table = new Datatable();
    table.autoApplySearch = "end";
    table.filter = { name: { type: "text", mapping: "customer.name" } };
    const req = { body: { filter: {}, search: { name: { value: "Ada" } } } };
    assert.deepEqual(await table.getAggregation(req), [{ $match: { "customer.name": "Ada" } }]);
    table.autoApplySearch = null;
    assert.deepEqual(await table.getAggregation(req), []);

    table.defaultUnwind = "$items";
    table.aggregation = async () => null;
    req.body.filter = { name: { value: "Ada" } };
    assert.deepEqual(await table.getAggregation(req), [{ $unwind: "$items" }, { $match: { "customer.name": "Ada" } }]);
});

test("filter and search each retain their configured position and both constrain the same field", async () => {
    const table = new Datatable();
    table.defaultUnwind = "$items";
    table.filter = { price: { type: "number", mapping: "items.price" } };
    const stage = { $match: { tenant: "A" } };
    table.aggregation = Object.freeze([stage]);
    const req = {
        body: {
            filter: { price: { operator: "$gte", value: 10 } },
            search: { price: { operator: "$lt", value: 20 } },
        },
    };
    const unwind = { $unwind: "$items" };
    const minimum = { $match: { "items.price": { $gte: 10 } } };
    const maximum = { $match: { "items.price": { $lt: 20 } } };
    table.autoApplySearch = "end";
    assert.deepEqual(await table.getAggregation(req), [unwind, minimum, stage, maximum]);
    table.autoApplyFilter = "end";
    assert.deepEqual(await table.getStatisticsAggregation(req), [unwind, stage, minimum, maximum]);
    table.autoApplySearch = "begin";
    assert.deepEqual(await table.getAggregation(req), [unwind, maximum, stage, minimum]);
    table.autoApplyFilter = null;
    assert.deepEqual(await table.getAggregation(req), [unwind, maximum, stage]);
});
