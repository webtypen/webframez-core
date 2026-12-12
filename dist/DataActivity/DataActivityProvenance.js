"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dataActivityProvenance = void 0;
/** Fixed scalar allowlist: never serialize SDK objects, prompts, tool arguments or credentials. */
function dataActivityProvenance(input) {
    var _a, _b, _c, _d;
    const result = {};
    const text = (value) => typeof value === "string" && value.trim() ? value.trim().slice(0, 256) : undefined;
    const evidence = (value) => ["runtime", "client_reported", "unknown"].includes(value) ? value : undefined;
    for (const [key, fields] of Object.entries({ agent: ["name", "id", "runId"], conversation: ["key", "id"],
        ai: ["platform", "provider", "model"], tool: ["name", "callId", "server"], apiFunction: ["scope", "name"] })) {
        if ((input === null || input === void 0 ? void 0 : input[key]) === null) {
            result[key] = null;
            continue;
        }
        const value = {};
        for (const field of fields) {
            const scalar = text((_a = input === null || input === void 0 ? void 0 : input[key]) === null || _a === void 0 ? void 0 : _a[field]);
            if (scalar !== undefined)
                value[field] = scalar;
        }
        for (const field of key === "ai" ? ["platformEvidence", "modelEvidence"] : key === "agent" || key === "conversation" ? ["evidence"] : []) {
            const scalar = evidence((_b = input === null || input === void 0 ? void 0 : input[key]) === null || _b === void 0 ? void 0 : _b[field]);
            if (scalar !== undefined)
                value[field] = scalar;
        }
        if (key === "tool" && ["mcp", "local", "provider"].includes((_c = input === null || input === void 0 ? void 0 : input.tool) === null || _c === void 0 ? void 0 : _c.transport))
            value.transport = input.tool.transport;
        if (Object.keys(value).length)
            result[key] = value;
    }
    if (["user", "agent", "system", "unknown"].includes((_d = input === null || input === void 0 ? void 0 : input.execution) === null || _d === void 0 ? void 0 : _d.type)) {
        result.execution = { type: input.execution.type };
        if (["http", "agent", "mcp", "job", "explicit"].includes(input.execution.via))
            result.execution.via = input.execution.via;
    }
    return result;
}
exports.dataActivityProvenance = dataActivityProvenance;
