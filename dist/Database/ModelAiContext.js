"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.modelAiContext = void 0;
/** Small reusable model description for agents; no schema/data reads. */
function modelAiContext(model) {
    var _a;
    const value = typeof model === "function" ? new model().__ai : model.__ai;
    const text = (input) => typeof input === "string" ? input.trim().slice(0, 2000) : "";
    const relevance = (value === null || value === void 0 ? void 0 : value.botContext) && value.botContext.relevance;
    if (relevance) {
        const { columns, daysBefore = 3, timeZone = "UTC" } = relevance;
        if (!Array.isArray(columns) || !columns.length || columns.length > 8 ||
            columns.some(key => typeof key !== "string" || !/^[a-zA-Z_][a-zA-Z0-9_]{0,99}$/.test(key) ||
                ["_id", "__proto__", "constructor", "prototype"].includes(key)) ||
            !Number.isInteger(daysBefore) || daysBefore < 1 || daysBefore > 30)
            throw new Error("Invalid bot relevance window");
        new Intl.DateTimeFormat("en", { timeZone });
        return { instructions: text(value === null || value === void 0 ? void 0 : value.instructions), recordContext: (value === null || value === void 0 ? void 0 : value.recordContext) === true,
            botContext: { instructions: text((value === null || value === void 0 ? void 0 : value.botContext) && value.botContext.instructions),
                relevance: { columns: [...new Set(columns)], daysBefore, timeZone } } };
    }
    return { instructions: text(value === null || value === void 0 ? void 0 : value.instructions), recordContext: (value === null || value === void 0 ? void 0 : value.recordContext) === true, botContext: (value === null || value === void 0 ? void 0 : value.botContext) === false ? false
            : { instructions: text((_a = value === null || value === void 0 ? void 0 : value.botContext) === null || _a === void 0 ? void 0 : _a.instructions) } };
}
exports.modelAiContext = modelAiContext;
