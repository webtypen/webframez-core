"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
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
    /** MongoDB storage diagnostics for operators. No application documents or identity fields are returned. */
    static storageSummary() {
        return __awaiter(this, void 0, void 0, function* () {
            const [stats] = yield this.aggregate([
                { $collStats: { storageStats: { scale: 1 } } },
                { $group: { _id: null, documents: { $sum: "$storageStats.count" }, documentBytes: { $sum: "$storageStats.size" },
                        storageBytes: { $sum: "$storageStats.storageSize" }, indexBytes: { $sum: "$storageStats.totalIndexSize" } } },
                { $project: { _id: 0 } },
            ], { maxTimeMS: 3000, allowDiskUse: false });
            return stats !== null && stats !== void 0 ? stats : null;
        });
    }
    /** Read-only MongoDB archive estimate. Bound the _id scan BEFORE testing dates, including pages with zero matches. */
    static archivePlan(before, options = {}) {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            const { afterId, limit = 500 } = options;
            if (!(before instanceof Date) || !Number.isFinite(before.getTime()) || before.getTime() > Date.now())
                throw new Error("Invalid archive cutoff.");
            if (!Number.isInteger(limit) || limit < 1 || limit > 5000)
                throw new Error("Invalid archive limit.");
            if (afterId !== undefined && (typeof afterId !== "string" || !/^[0-9a-f]{24}$/i.test(afterId)))
                throw new Error("Invalid archive cursor.");
            const rows = yield this.aggregate([
                ...(afterId ? [{ $match: { _id: { $gt: yield this.objectId(afterId) } } }] : []),
                { $sort: { _id: 1 } }, { $limit: limit + 1 },
                { $project: { eligible: { $and: [{ $eq: [{ $type: "$timestamp" }, "date"] }, { $lt: ["$timestamp", before] }] },
                        bytes: { $bsonSize: "$$ROOT" } } },
            ], { maxTimeMS: 5000, allowDiskUse: false });
            const examined = Math.min(rows.length, limit);
            let eligible = 0, bytes = 0;
            for (let i = 0; i < examined; i++) {
                if (((_a = rows[i]._id) === null || _a === void 0 ? void 0 : _a._bsontype) !== "ObjectId")
                    throw new Error("Archive planning requires MongoDB ObjectIds.");
                if (rows[i].eligible) {
                    eligible++;
                    bytes += rows[i].bytes;
                }
            }
            const nextId = rows.length > limit ? String(rows[limit - 1]._id) : null;
            return { examined, eligible, bytes, nextId };
        });
    }
}
exports.DataActivityEntry = DataActivityEntry;
