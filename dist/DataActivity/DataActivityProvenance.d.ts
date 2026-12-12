import type { DataActivityProvenance } from "./DataActivityTypes";
/** Fixed scalar allowlist: never serialize SDK objects, prompts, tool arguments or credentials. */
export declare function dataActivityProvenance(input: any): DataActivityProvenance;
