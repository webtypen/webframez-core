"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DataActivityEntry = void 0;
const Config_1 = require("../Config");
const Model_1 = require("../Database/Model");
/** Query with ordinary Model methods; consumers must apply their own tenant/authorization filters. */
class DataActivityEntry extends Model_1.Model {
    constructor() {
        super(...arguments);
        this.__table = Config_1.Config.get("dataActivity.collection") || "data_activities";
        this.__connection = Config_1.Config.get("dataActivity.connection");
        this.__dataActivity = false;
    }
}
exports.DataActivityEntry = DataActivityEntry;
