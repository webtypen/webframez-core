"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.nextAutomationExecution = exports.matchesAutomationExecutions = exports.getDueAutomationExecutions = void 0;
const moment_timezone_1 = __importDefault(require("moment-timezone"));
const DateFunctions_1 = require("../Functions/DateFunctions");
function pushIfDue(out, entry, since, until) {
    if (entry.dueAt.isAfter(since) && !entry.dueAt.isAfter(until)) {
        out.push(entry);
    }
}
function getDueAutomationExecutions(executions, since, until, timezone = "Europe/Berlin", identifier) {
    const out = [];
    const days = DateFunctions_1.DateFunctions.getDays();
    const now = until.clone().tz(timezone);
    const checkedSince = since.clone().tz(timezone);
    for (const execution of executions || []) {
        if (!Array.isArray(execution)) {
            continue;
        }
        const [type, value, rawOptions, rawExtraOptions] = execution;
        const options = type === "monthly" && typeof rawOptions === "string" ? rawExtraOptions : rawOptions;
        if (type !== "every_x_secs" && type !== "every_x_mins" && type !== "daily" && type !== "every_hour" && type !== "monthly" && !days.includes(type)) {
            continue;
        }
        if (type === "every_x_secs" && (!Number.isSafeInteger(value) || value < 5 || value > 86400)) {
            continue;
        }
        if (type === "every_x_mins" && (!value || isNaN(parseInt(value)) || parseInt(value) <= 0)) {
            continue;
        }
        if (type === "monthly" && (!value || isNaN(parseInt(value)) || parseInt(value) < 1 || parseInt(value) > 31)) {
            continue;
        }
        if ((type === "daily" || days.includes(type)) && !(0, moment_timezone_1.default)(value, "HH:mm", true).isValid()) {
            continue;
        }
        if (type === "monthly" && (typeof rawOptions !== "string" || !(0, moment_timezone_1.default)(rawOptions, "HH:mm", true).isValid())) {
            continue;
        }
        const executionKey = type === "monthly"
            ? `${type}-${value}-${rawOptions}`
            : type + "-" + (value !== undefined && value !== null ? value : "0");
        const executionIdentifier = options && options.identifier ? options.identifier : identifier || null;
        const entry = (dueAt, executionValue = value) => ({
            type: type,
            value: executionValue,
            options: options,
            executionKey: executionKey,
            identifier: executionIdentifier,
            dueAt: dueAt,
        });
        if (type === "every_x_secs") {
            // UTC interval boundaries avoid duplicate keys at DST fall-back.
            const interval = value * 1000;
            const first = (Math.floor(checkedSince.valueOf() / interval) + 1) * interval;
            const last = Math.floor(now.valueOf() / interval) * interval;
            const start = (options === null || options === void 0 ? void 0 : options.catchUp) === "latest" ? last : first;
            for (let timestamp = start; timestamp >= first && timestamp <= last; timestamp += interval) {
                pushIfDue(out, entry((0, moment_timezone_1.default)(timestamp).tz(timezone)), checkedSince, now);
            }
            continue;
        }
        if (type === "every_hour") {
            const minute = parseInt(value && !isNaN(parseInt(value)) ? value : "0");
            let dueAt = checkedSince.clone().startOf("hour").minute(minute).second(0).millisecond(0);
            if (!dueAt.isAfter(checkedSince)) {
                dueAt.add(1, "hour");
            }
            while (!dueAt.isAfter(now)) {
                pushIfDue(out, entry(dueAt, minute), checkedSince, now);
                dueAt = dueAt.clone().add(1, "hour");
            }
            continue;
        }
        if (type === "every_x_mins") {
            const intervalMinutes = parseInt(value);
            let dueAt = checkedSince.clone().startOf("minute").second(0).millisecond(0);
            if (!dueAt.isAfter(checkedSince)) {
                dueAt.add(1, "minute");
            }
            while (!dueAt.isAfter(now)) {
                const diffMins = dueAt.diff(dueAt.clone().startOf("day"), "minutes");
                if (diffMins % intervalMinutes === 0) {
                    pushIfDue(out, entry(dueAt), checkedSince, now);
                }
                dueAt = dueAt.clone().add(1, "minute");
            }
            continue;
        }
        if (type === "daily") {
            let day = checkedSince.clone().startOf("day");
            const endDay = now.clone().startOf("day");
            while (!day.isAfter(endDay)) {
                pushIfDue(out, entry(moment_timezone_1.default.tz(`${day.format("YYYY-MM-DD")} ${value}`, "YYYY-MM-DD HH:mm", timezone)), checkedSince, now);
                day = day.clone().add(1, "day");
            }
            continue;
        }
        if (type === "monthly") {
            const dayOfMonth = parseInt(value);
            const time = rawOptions;
            let month = checkedSince.clone().startOf("month");
            const endMonth = now.clone().startOf("month");
            while (!month.isAfter(endMonth)) {
                if (dayOfMonth <= month.daysInMonth()) {
                    const day = month.clone().date(dayOfMonth);
                    pushIfDue(out, entry(moment_timezone_1.default.tz(`${day.format("YYYY-MM-DD")} ${time}`, "YYYY-MM-DD HH:mm", timezone)), checkedSince, now);
                }
                month = month.clone().add(1, "month");
            }
            continue;
        }
        if (days.includes(type)) {
            const isoWeekday = days.indexOf(type) + 1;
            let day = checkedSince.clone().startOf("day");
            const endDay = now.clone().startOf("day");
            while (!day.isAfter(endDay)) {
                if (day.isoWeekday() === isoWeekday) {
                    pushIfDue(out, entry(moment_timezone_1.default.tz(`${day.format("YYYY-MM-DD")} ${value}`, "YYYY-MM-DD HH:mm", timezone)), checkedSince, now);
                }
                day = day.clone().add(1, "day");
            }
        }
    }
    return out;
}
exports.getDueAutomationExecutions = getDueAutomationExecutions;
function matchesAutomationExecutions(executions, date, timezone = "Europe/Berlin") {
    if (!executions || executions.length < 1 || !date) {
        return false;
    }
    return executions.some(execution => {
        const dueAt = (0, moment_timezone_1.default)(date).tz(timezone).millisecond(0);
        if ((execution === null || execution === void 0 ? void 0 : execution[0]) !== "every_x_secs")
            dueAt.second(0);
        return getDueAutomationExecutions([execution], dueAt.clone().subtract(1, "millisecond"), dueAt, timezone)
            .some(item => item.dueAt.isSame(dueAt));
    });
}
exports.matchesAutomationExecutions = matchesAutomationExecutions;
/** Next wall-clock automation occurrence, preserving the scheduler's timezone/DST semantics. */
function nextAutomationExecution(executions, after, timezone = "Europe/Berlin") {
    const since = (0, moment_timezone_1.default)(after).tz(timezone);
    if (!since.isValid() || !moment_timezone_1.default.tz.zone(timezone))
        throw new Error("Invalid automation time or timezone");
    // Catch-up coalesces missed checks, not predictions of the next occurrence.
    const prediction = executions.map(execution => (execution === null || execution === void 0 ? void 0 : execution[0]) === "every_x_secs"
        ? [execution[0], execution[1], Object.assign(Object.assign({}, execution[2]), { catchUp: undefined })]
        : execution);
    // Short windows avoid materializing months of minute/hourly occurrences just to find one.
    const windows = [[1, "minutes"], [1, "hours"], [1, "days"], [8, "days"], [2, "months"]];
    for (const [amount, unit] of windows) {
        const due = getDueAutomationExecutions(prediction, since, since.clone().add(amount, unit), timezone);
        const first = due.reduce((best, entry) => !best || entry.dueAt.isBefore(best.dueAt) ? entry : best, null);
        if (first)
            return first.dueAt.toDate();
    }
    return null;
}
exports.nextAutomationExecution = nextAutomationExecution;
