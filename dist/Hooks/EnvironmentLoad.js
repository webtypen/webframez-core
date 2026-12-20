"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EnvironmentLoad = exports.validScope = void 0;
const node_crypto_1 = require("node:crypto");
const empty = () => Array(14).fill(0);
function merge(total, row) {
    for (let i = 0; i < row.length; i++) {
        total[i] = i === 11 ? Math.max(total[i], row[i]) : total[i] + row[i];
    }
}
function validScope(scope) {
    return typeof scope === "string" && /^[a-f0-9]{24}$/.test(scope);
}
exports.validScope = validScope;
/** Fixed working set. Raw registry keys live only in memory. */
class EnvironmentLoad {
    constructor(previous) {
        this.rows = new Map();
        this.hits = new Map();
        this.other = empty();
        this.unknown = empty();
        if (previous) {
            for (const [scope, row] of previous.rows)
                if (row[6])
                    this.row(scope)[6] = row[6];
            this.other[6] = previous.other[6];
            this.unknown[6] = previous.unknown[6];
        }
    }
    row(scope) {
        let row = this.rows.get(scope);
        if (!row) {
            if (this.rows.size >= 128)
                return this.other;
            row = empty();
            this.rows.set(scope, row);
        }
        return row;
    }
    request(scope, api, us, failed) {
        const row = scope ? this.row(scope) : this.unknown;
        const i = api ? 3 : 0;
        row[i]++;
        row[i + 1] += Number(failed);
        row[i + 2] += us;
    }
    /** Bound drilldown to admitted environments and static catalog indices. */
    hit(scope, index) {
        if (this.row(scope) === this.other)
            return;
        let counts = this.hits.get(scope);
        if (!counts) {
            counts = new Uint32Array(64);
            this.hits.set(scope, counts);
        }
        if (counts[index] < 0xffffffff)
            counts[index]++;
    }
    leader(scope) {
        const counts = this.hits.get(scope);
        if (!counts)
            return null;
        let best = 4;
        for (let i = 5; i < counts.length; i++)
            if (counts[i] > counts[best])
                best = i;
        const total = counts.reduce((sum, n) => sum + n, 0);
        return [best, counts[best], total - counts[best]];
    }
    socket(scope, kind, value, bytes) {
        const row = scope === "other" ? this.other : scope === "unknown" ? this.unknown : this.row(scope);
        switch (kind) {
            case "open":
                row[6]++;
                row[7]++;
                break;
            case "close":
                row[6] = Math.max(0, row[6] - 1);
                break;
            case "flush":
                row[8] += value;
                row[9] += bytes;
                break;
            case "blocked":
                row[10]++;
                row[11] = Math.max(value, row[11]);
                break;
            case "drop":
                row[12] += value;
                break;
            case "busy":
                row[13]++;
                break;
        }
        return row === this.other ? "other" : scope;
    }
    encode(key, mask) {
        const other = this.other.slice();
        const top = [];
        const score = (r) => r[0] + r[3] + r[8];
        const ranked = [...this.rows].sort((a, b) => score(b[1]) - score(a[1]) || b[1][6] - a[1][6]);
        for (const [scope, row] of ranked) {
            if (top.length === 8)
                merge(other, row);
            else
                top.push([(0, node_crypto_1.createHmac)("sha256", key).update(scope).digest("hex").slice(0, 24), row, this.leader(scope)]);
        }
        return { mask, top, other, unknown: this.unknown };
    }
}
exports.EnvironmentLoad = EnvironmentLoad;
