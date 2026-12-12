"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.modelAiContext = void 0;
/** Small reusable model description for agents; no schema/data reads. */
function modelAiContext(model) {
    var _a;
    const value = typeof model === "function" ? new model().__ai : model.__ai;
    const text = (input) => typeof input === "string" ? input.trim().slice(0, 2000) : "";
    return { instructions: text(value === null || value === void 0 ? void 0 : value.instructions), recordContext: (value === null || value === void 0 ? void 0 : value.recordContext) === true, botContext: (value === null || value === void 0 ? void 0 : value.botContext) === false ? false
            : { instructions: text((_a = value === null || value === void 0 ? void 0 : value.botContext) === null || _a === void 0 ? void 0 : _a.instructions) } };
}
exports.modelAiContext = modelAiContext;
