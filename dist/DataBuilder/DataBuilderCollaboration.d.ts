import type { Request } from "../Router/Request";
import type { DataBuilderFields, DataBuilderType } from "./DataBuilderTypes";
export type DataBuilderCollaboration = {
    revisioned: boolean;
    revision?: string;
    fields: DataBuilderFields;
};
export declare class DataBuilderConflict extends Error {
    readonly statusCode = 409;
    readonly code = "revision_conflict";
    constructor();
}
export declare function supportsRevision(type: DataBuilderType): boolean;
/** Unversioned records get a token on their first guarded write, never during a read. */
export declare function recordRevision(record: any): string;
export declare function revisionCondition(record: any, req: Request): {
    "__builder.revision": any;
};
type FieldAccess = {
    readable: DataBuilderFields;
    writable: DataBuilderFields;
    shared: DataBuilderFields;
    complete: boolean;
};
/** Compute per-recipient projections from the selected form, never the stored document or submitted keys. */
export declare function formAccess(type: DataBuilderType, req: Request, resolveType: (key: string) => string): Promise<FieldAccess>;
export {};
