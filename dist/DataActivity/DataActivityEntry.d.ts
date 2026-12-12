import { Model } from "../Database/Model";
import type { DataActivityRecord } from "./DataActivityTypes";
/** Query with ordinary Model methods; consumers must apply their own tenant/authorization filters. */
export declare class DataActivityEntry extends Model {
    __table: any;
    __connection: any;
    __dataActivity: boolean;
    /** MongoDB storage diagnostics for operators. No application documents or identity fields are returned. */
    static storageSummary(): Promise<{
        documents: number;
        documentBytes: number;
        storageBytes: number;
        indexBytes: number;
    } | null>;
    /** Read-only MongoDB archive estimate. Bound the _id scan BEFORE testing dates, including pages with zero matches. */
    static archivePlan(before: Date, options?: {
        afterId?: string;
        limit?: number;
    }): Promise<{
        examined: number;
        eligible: number;
        bytes: number;
        nextId: string | null;
    }>;
}
export interface DataActivityEntry extends DataActivityRecord {
}
