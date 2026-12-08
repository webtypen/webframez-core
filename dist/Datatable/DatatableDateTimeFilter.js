"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.datatableDateTimeFilterMatch = void 0;
const moment_timezone_1 = __importDefault(require("moment-timezone"));
const datetimeFormat = "YYYY-MM-DD HH:mm";
const datetimeFormats = [datetimeFormat, "YYYY-MM-DD[T]HH:mm"];
function parseDateTime(value, timezone) {
    if (typeof value !== "string")
        return undefined;
    const input = moment_timezone_1.default.utc(value.trim(), datetimeFormats, true);
    if (!input.isValid())
        return undefined;
    if (!timezone)
        return input;
    const local = input.format(datetimeFormat);
    const zoned = moment_timezone_1.default.tz(local, datetimeFormat, true, timezone);
    return zoned.format(datetimeFormat) === local ? zoned : undefined;
}
/** Match complete minutes. Strings are stored in local YYYY-MM-DD HH:mm format. */
function datatableDateTimeFilterMatch(operator, value, castToDate = false, timezone) {
    if (operator !== "==" && operator !== "between")
        return null;
    if (timezone && !moment_timezone_1.default.tz.zone(timezone))
        return undefined;
    const dates = value && typeof value === "object" ? value : { date1: value };
    const zone = castToDate ? timezone !== null && timezone !== void 0 ? timezone : moment_timezone_1.default.tz.guess() : undefined;
    const start = parseDateTime(dates.date1, zone);
    const end = operator === "between" ? parseDateTime(dates.date2, zone) : start;
    if (!start || !end || end.isBefore(start))
        return undefined;
    const nextMinute = end.clone().add(1, "minute");
    return castToDate
        ? { $gte: start.toDate(), $lt: nextMinute.toDate() }
        : { $gte: start.format(datetimeFormat), $lt: nextMinute.format(datetimeFormat) };
}
exports.datatableDateTimeFilterMatch = datatableDateTimeFilterMatch;
