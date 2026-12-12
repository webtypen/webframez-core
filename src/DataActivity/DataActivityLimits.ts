import type { DataActivityModelOptions } from "./DataActivityTypes";

export class DataActivityLimitError extends Error {}

/** Finite ceilings also protect deployments with accidentally invalid configuration. */
export function dataActivityLimits(options: DataActivityModelOptions) {
    const limit = (value: number | undefined, fallback: number, min: number, max: number) =>
        Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value!))) : fallback;
    return {
        maxSnapshotBytes: limit(options.maxSnapshotBytes, 256 * 1024, 1024, 1024 * 1024),
        maxEventBytes: limit(options.maxEventBytes, 64 * 1024, 4096, 1024 * 1024),
        maxChanges: limit(options.maxChanges, 100, 1, 1000),
        maxTextDiffLength: limit(options.maxTextDiffLength, 16 * 1024, 256, 64 * 1024),
    };
}

/** Conservative UTF-8/JSON size plus per-node overhead; no serialization of a whole document. */
export class DataActivityBudget {
    private remaining: number;
    private nodes = 0;

    constructor(bytes: number) {
        this.remaining = bytes;
    }

    add(value: any, depth: number, key?: string) {
        if (++this.nodes > 10000 || depth > 32) throw new DataActivityLimitError("Activity complexity limit.");
        this.remaining -= 16;
        for (const text of [key, typeof value === "string" ? value : undefined]) {
            if (text === undefined) continue;
            if (text.length > this.remaining) throw new DataActivityLimitError("Activity size limit.");
            this.remaining -= Buffer.byteLength(JSON.stringify(text), "utf8");
        }
        if (typeof value === "number" || typeof value === "bigint") this.remaining -= 32;
        if (value instanceof Date || value?._bsontype === "ObjectId" || value?._bsontype === "ObjectID") this.remaining -= 32;
        if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) this.remaining -= value.byteLength;
        if (this.remaining < 0) throw new DataActivityLimitError("Activity size limit.");
    }

    check(value: any, depth = 0, seen = new Set<any>(), key?: string): void {
        this.add(value, depth, key);
        if (!value || typeof value !== "object" || value instanceof Date || value._bsontype === "ObjectId" || value._bsontype === "ObjectID") return;
        if (seen.has(value)) throw new DataActivityLimitError("Cyclic activity data.");
        seen.add(value);
        for (const name in value) {
            if (Object.prototype.hasOwnProperty.call(value, name)) this.check(value[name], depth + 1, seen, name);
        }
        seen.delete(value);
    }
}
