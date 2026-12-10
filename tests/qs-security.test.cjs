const test = require('node:test');
const assert = require('node:assert/strict');
const qs = require('qs');

// GHSA-6pq8-jhm2-2vcw: comma serialization must not crash on attacker-controlled objects.
test('qs comma arrays tolerate non-callable toString properties', () => {
    const inputs = [
        JSON.parse('{"a":[{"toString":"x"}]}'),
        qs.parse('a[0][toString]=x', { allowPrototypes: true }),
        qs.parse('a[][b]=c', { plainObjects: true }),
    ];

    for (const input of inputs) {
        for (const encodeValuesOnly of [false, true]) {
            assert.doesNotThrow(() => qs.stringify(input, { arrayFormat: 'comma', encodeValuesOnly }));
        }
    }

    assert.equal(decodeURIComponent(qs.stringify({ a: ['x', 'y'] }, { arrayFormat: 'comma' })), 'a=x,y');
});
