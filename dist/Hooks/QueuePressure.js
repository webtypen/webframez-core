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
exports.monitorPool = exports.pressure = exports.observePressure = void 0;
let sink;
let sampleDepth = false;
function observePressure(next, depth = false) {
    sink = next;
    sampleDepth = depth;
}
exports.observePressure = observePressure;
function pressure(event, value, extra, more) {
    sink === null || sink === void 0 ? void 0 : sink(event, value, extra, more);
}
exports.pressure = pressure;
// A single designated process per installation. Never fall back to a scan.
// Limit both work and result size, never request a job or its arguments.
function monitorPool(capacity, reserved, active, collection) {
    const target = sink;
    if (!target)
        return;
    let stopped = false, busy = false;
    const tick = () => __awaiter(this, void 0, void 0, function* () {
        var _a, _b, _c, _d;
        if (stopped || target !== sink)
            return;
        target("slots", capacity, reserved, active());
        if (!sampleDepth || busy)
            return;
        busy = true;
        try {
            const rows = yield collection().aggregate([
                { $match: { status: "pending" } },
                { $limit: 257 },
                { $group: { _id: null, pending: { $sum: 1 },
                        delayed: { $sum: { $cond: [{ $gt: ["$not_before", new Date()] }, 1, 0] } } } },
            ], { hint: "queue_depth", maxTimeMS: 200, allowDiskUse: false }).toArray();
            if (!stopped && target === sink)
                target("depth", (_b = (_a = rows[0]) === null || _a === void 0 ? void 0 : _a.pending) !== null && _b !== void 0 ? _b : 0, (_d = (_c = rows[0]) === null || _c === void 0 ? void 0 : _c.delayed) !== null && _d !== void 0 ? _d : 0);
        }
        catch (_e) {
            // Absent sample, including unsupported adapters and missing index.
        }
        finally {
            busy = false;
        }
    });
    void tick();
    const timer = setInterval(tick, 30000);
    timer.unref();
    return () => {
        stopped = true;
        clearInterval(timer);
    };
}
exports.monitorPool = monitorPool;
