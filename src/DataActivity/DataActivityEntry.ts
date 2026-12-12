import { Config } from "../Config";
import { Model } from "../Database/Model";
import type { DataActivityRecord } from "./DataActivityTypes";

/** Query with ordinary Model methods; consumers must apply their own tenant/authorization filters. */
export class DataActivityEntry extends Model {
    __table = Config.get("dataActivity.collection") || "data_activities";
    __connection = Config.get("dataActivity.connection");
    __dataActivity = false;
}

export interface DataActivityEntry extends DataActivityRecord {}
