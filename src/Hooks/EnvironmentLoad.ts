import { createHmac } from "node:crypto";

export type LoadOptions = { key: string; http?: boolean; sockets?: boolean };

export type SocketSample = "open" | "close" | "flush" | "blocked" | "drop" | "busy";

const empty = () => Array<number>(14).fill(0);

function merge(total: number[], row: number[]) {
    for (let i = 0; i < row.length; i++) {
        total[i] = i === 11 ? Math.max(total[i], row[i]) : total[i] + row[i];
    }
}

export function validScope(scope: unknown): scope is string {
    return typeof scope === "string" && /^[a-f0-9]{24}$/.test(scope);
}

/** Fixed working set. Raw registry keys live only in memory. */
export class EnvironmentLoad {
    private rows = new Map<string, number[]>();
    private hits = new Map<string, Uint32Array>();
    private other = empty();
    private unknown = empty();

    constructor(previous?: EnvironmentLoad) {
        if (previous) {
            for (const [scope, row] of previous.rows) if (row[6]) this.row(scope)[6] = row[6];
            this.other[6] = previous.other[6];
            this.unknown[6] = previous.unknown[6];
        }
    }

    private row(scope: string) {
        let row = this.rows.get(scope);
        if (!row) {
            if (this.rows.size >= 128) return this.other;
            row = empty();
            this.rows.set(scope, row);
        }
        return row;
    }

    request(scope: string | undefined, api: boolean, us: number, failed: boolean) {
        const row = scope ? this.row(scope) : this.unknown;
        const i = api ? 3 : 0;
        row[i]++;
        row[i + 1] += Number(failed);
        row[i + 2] += us;
    }

    /** Bound drilldown to admitted environments and static catalog indices. */
    hit(scope: string, index: number) {
        if (this.row(scope) === this.other) return;
        let counts = this.hits.get(scope);
        if (!counts) {
            counts = new Uint32Array(64);
            this.hits.set(scope, counts);
        }
        if (counts[index] < 0xffffffff) counts[index]++;
    }

    private leader(scope: string) {
        const counts = this.hits.get(scope);
        if (!counts) return null;
        let best = 4;
        for (let i = 5; i < counts.length; i++) if (counts[i] > counts[best]) best = i;
        const total = counts.reduce((sum, n) => sum + n, 0);
        return [best, counts[best], total - counts[best]];
    }

    socket(scope: string, kind: SocketSample, value: number, bytes: number) {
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

    encode(key: string, mask: number) {
        const other = this.other.slice();
        const top: [string, number[], number[] | null][] = [];
        const score = (r: number[]) => r[0] + r[3] + r[8];
        const ranked = [...this.rows].sort((a, b) => score(b[1]) - score(a[1]) || b[1][6] - a[1][6]);
        for (const [scope, row] of ranked) {
            if (top.length === 8) merge(other, row);
            else top.push([createHmac("sha256", key).update(scope).digest("hex").slice(0, 24), row, this.leader(scope)]);
        }
        return { mask, top, other, unknown: this.unknown };
    }
}
