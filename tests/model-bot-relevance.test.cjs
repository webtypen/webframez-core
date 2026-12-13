const test = require("node:test");
const assert = require("node:assert/strict");
const { modelAiContext } = require("../dist");

test("bot relevance is opt-in, bounded and only accepts top-level date fields", () => {
    const read = relevance => modelAiContext({ __ai: { botContext: { relevance } } }).botContext.relevance;
    assert.equal(read(undefined), undefined);
    assert.deepEqual(read({ columns: ["start", "end", "start"] }), { columns: ["start", "end"], daysBefore: 3, timeZone: "UTC" });
    for (const columns of [[], ["$where"], ["nested.date"], ["_id"], ["__proto__"]]) assert.throws(() => read({ columns }));
    assert.throws(() => read({ columns: ["date"], daysBefore: 0 }));
    assert.throws(() => read({ columns: ["date"], timeZone: "bad-zone" }));
});
