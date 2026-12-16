const test = require("node:test");
const assert = require("node:assert/strict");
const { PermissionResolver } = require("../dist/Auth");

test("scoped permissions preserve explicit denials and source names", () => {
    const resolver = new PermissionResolver([
        { name: "role", allow: ["time.*"] },
        { name: "limit", deny: ["time.all"] },
    ]);
    assert.deepEqual(resolver.explain("time.all"), { allowed: false, grantedBy: ["role"], deniedBy: ["limit"] });
    assert.equal(resolver.can("time.own"), true);
    assert.deepEqual(resolver.filter({ tenant: 1 }, { "time.all": {}, "time.own": { user: 2 } }),
        { $and: [{ tenant: 1 }, { $or: [{ user: 2 }] }] });
    assert.deepEqual(resolver.filter({ tenant: 1 }, { unknown: {} }), { $and: [{ tenant: 1 }, { _id: { $in: [] } }] });
    assert.throws(() => resolver.filter({}, {}));
});
