import type { DataActivityChange, DataActivityTextPatch } from "./DataActivityTypes";
import { DataActivityLimitError } from "./DataActivityLimits";
/** Bounded Myers diff. Large rewrites fall back to one trimmed replacement. */
export declare function createDataActivityTextPatch(before: string, after: string): DataActivityTextPatch;
export declare function applyDataActivityTextPatch(value: string, patch: DataActivityTextPatch, reverse?: boolean): string;
export declare class DataActivityEventLimitError extends DataActivityLimitError {
}
export declare function dataActivityChanges(before: any, after: any, threshold: number, maxChanges?: number, maxTextDiffLength?: number, maxEventBytes?: number): DataActivityChange[];
