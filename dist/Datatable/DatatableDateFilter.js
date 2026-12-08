"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.datatableDateFilterMatch = void 0;
const moment_1 = __importDefault(require("moment"));
const dateFormats = ["YYYY-MM-DD", "DD.MM.YYYY"];
const dateToken = "(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{2}\\.[0-9]{2}\\.[0-9]{4})";
const legacyDateExpression = new RegExp(`^(${dateToken})(?:\\s*-\\s*(${dateToken}))?$`);
function isDatatableDateFilterType(type) {
    return type === "date" || type === "date-range" || type === "daterange";
}
function parseDate(value) {
    if (typeof value !== "string")
        return undefined;
    const date = (0, moment_1.default)(value.trim(), dateFormats, true);
    return date.isValid() ? date : undefined;
}
/** null leaves legacy operators to Datatable; undefined denotes an invalid date input. */
function datatableDateFilterMatch(type, operator, value, castToDate = false) {
    var _a;
    if (!isDatatableDateFilterType(type))
        return null;
    const structured = value !== null && typeof value === "object" && !Array.isArray(value);
    if (operator === "between" && structured) {
        const { date1, date2 } = value;
        const start = parseDate(date1);
        const end = parseDate(date2);
        if (!start || !end || end.isBefore(start))
            return undefined;
        return castToDate
            ? { $gte: start.toDate(), $lt: end.add(1, "day").toDate() }
            : { $gte: start.format("YYYY-MM-DD"), $lte: end.format("YYYY-MM-DD") };
    }
    if (operator === "==" && structured && type !== "date") {
        return (_a = parseDate(value.date1)) === null || _a === void 0 ? void 0 : _a.format("YYYY-MM-DD");
    }
    if (typeof value !== "string" || (operator !== "==" && !(operator === "between" && type !== "date")))
        return null;
    const legacy = legacyDateExpression.exec(value.trim());
    if (!legacy)
        return null;
    const start = parseDate(legacy[1]);
    if (!start)
        return undefined;
    if (!legacy[2])
        return start.format("YYYY-MM-DD");
    if (type === "date")
        return null;
    const end = parseDate(legacy[2]);
    // Older textual range filters use inclusive string bounds.
    return end && !end.isBefore(start) ? { $gte: start.format("YYYY-MM-DD"), $lte: end.format("YYYY-MM-DD") } : undefined;
}
exports.datatableDateFilterMatch = datatableDateFilterMatch;
