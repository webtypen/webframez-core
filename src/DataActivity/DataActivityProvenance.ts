import type { DataActivityProvenance } from "./DataActivityTypes";

/** Fixed scalar allowlist: never serialize SDK objects, prompts, tool arguments or credentials. */
export function dataActivityProvenance(input: any): DataActivityProvenance {
    const result: any = {};
    const text = (value: any) => typeof value === "string" && value.trim() ? value.trim().slice(0, 256) : undefined;
    const evidence = (value: any) => ["runtime", "client_reported", "unknown"].includes(value) ? value : undefined;
    for (const [key, fields] of Object.entries({ agent: ["name", "id", "runId"], conversation: ["key", "id"],
        ai: ["platform", "provider", "model"], tool: ["name", "callId", "server"], apiFunction: ["scope", "name"] })) {
        if (input?.[key] === null) { result[key] = null; continue; }
        const value: any = {};
        for (const field of fields) {
            const scalar = text(input?.[key]?.[field]);
            if (scalar !== undefined) value[field] = scalar;
        }
        for (const field of key === "ai" ? ["platformEvidence", "modelEvidence"] : key === "agent" || key === "conversation" ? ["evidence"] : []) {
            const scalar = evidence(input?.[key]?.[field]);
            if (scalar !== undefined) value[field] = scalar;
        }
        if (key === "tool" && ["mcp", "local", "provider"].includes(input?.tool?.transport)) value.transport = input.tool.transport;
        if (Object.keys(value).length) result[key] = value;
    }
    if (["user", "agent", "system", "unknown"].includes(input?.execution?.type)) {
        result.execution = { type: input.execution.type };
        if (["http", "agent", "mcp", "job", "explicit"].includes(input.execution.via)) result.execution.via = input.execution.via;
    }
    return result;
}
