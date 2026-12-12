import { Config } from "../Config";
import { Model } from "../Database/Model";
import type { DataActivityRecord } from "./DataActivityTypes";

/** Query with ordinary Model methods; consumers must apply their own tenant/authorization filters. */
export class DataActivityEntry extends Model {
    __table = Config.get("dataActivity.collection") || "data_activities";
    __connection = Config.get("dataActivity.connection");
    __dataActivity = false;

    /** MongoDB storage diagnostics for operators. No application documents or identity fields are returned. */
    static async storageSummary(): Promise<{ documents: number; documentBytes: number; storageBytes: number; indexBytes: number } | null> {
        const [stats] = await this.aggregate([
            { $collStats: { storageStats: { scale: 1 } } },
            { $group: { _id: null, documents: { $sum: "$storageStats.count" }, documentBytes: { $sum: "$storageStats.size" },
                storageBytes: { $sum: "$storageStats.storageSize" }, indexBytes: { $sum: "$storageStats.totalIndexSize" } } },
            { $project: { _id: 0 } },
        ], { maxTimeMS: 3000, allowDiskUse: false });
        return stats ?? null;
    }

    /** Read-only MongoDB archive estimate. Bound the _id scan BEFORE testing dates, including pages with zero matches. */
    static async archivePlan(before: Date, options: { afterId?: string; limit?: number } = {}) {
        const { afterId, limit = 500 } = options;
        if (!(before instanceof Date) || !Number.isFinite(before.getTime()) || before.getTime() > Date.now()) throw new Error("Invalid archive cutoff.");
        if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new Error("Invalid archive limit.");
        if (afterId !== undefined && (typeof afterId !== "string" || !/^[0-9a-f]{24}$/i.test(afterId))) throw new Error("Invalid archive cursor.");

        const rows = await this.aggregate([
            ...(afterId ? [{ $match: { _id: { $gt: await this.objectId(afterId) } } }] : []),
            { $sort: { _id: 1 } }, { $limit: limit + 1 },
            { $project: { eligible: { $and: [{ $eq: [{ $type: "$timestamp" }, "date"] }, { $lt: ["$timestamp", before] }] },
                bytes: { $bsonSize: "$$ROOT" } } },
        ], { maxTimeMS: 5000, allowDiskUse: false });
        const examined = Math.min(rows.length, limit);
        let eligible = 0, bytes = 0;
        for (let i = 0; i < examined; i++) {
            if (rows[i]._id?._bsontype !== "ObjectId") throw new Error("Archive planning requires MongoDB ObjectIds.");
            if (rows[i].eligible) { eligible++; bytes += rows[i].bytes; }
        }
        const nextId = rows.length > limit ? String(rows[limit - 1]._id) : null;
        return { examined, eligible, bytes, nextId };
    }
}

export interface DataActivityEntry extends DataActivityRecord {}
