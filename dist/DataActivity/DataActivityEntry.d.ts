import { Model } from "../Database/Model";
import type { DataActivityRecord } from "./DataActivityTypes";
/** Query with ordinary Model methods; consumers must apply their own tenant/authorization filters. */
export declare class DataActivityEntry extends Model {
    __table: any;
    __connection: any;
    __dataActivity: boolean;
}
export interface DataActivityEntry extends DataActivityRecord {
}
