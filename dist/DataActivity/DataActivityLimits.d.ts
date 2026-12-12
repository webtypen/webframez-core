import type { DataActivityModelOptions } from "./DataActivityTypes";
export declare class DataActivityLimitError extends Error {
}
/** Finite ceilings also protect deployments with accidentally invalid configuration. */
export declare function dataActivityLimits(options: DataActivityModelOptions): {
    maxSnapshotBytes: number;
    maxEventBytes: number;
    maxChanges: number;
    maxTextDiffLength: number;
};
/** Conservative UTF-8/JSON size plus per-node overhead; no serialization of a whole document. */
export declare class DataActivityBudget {
    private remaining;
    private nodes;
    constructor(bytes: number);
    add(value: any, depth: number, key?: string): void;
    check(value: any, depth?: number, seen?: Set<any>, key?: string): void;
}
