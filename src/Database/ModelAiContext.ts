/** Server-owned model guidance. Never populate this from persisted fields or request data. */
export type ModelAiContext = {
    instructions?: string;
    botContext?: false | {
        instructions?: string;
        /** Indexed date columns. Only registered, authorized bot sources are scheduled. */
        relevance?: { columns: readonly string[]; daysBefore?: number; timeZone?: string };
    };
    /** Explicit opt-in for private per-record AI notes and ignore preferences. */
    recordContext?: boolean;
};

/** Small reusable model description for agents; no schema/data reads. */
export function modelAiContext(model: { __ai?: ModelAiContext } | (new () => { __ai?: ModelAiContext })): ModelAiContext {
    const value = typeof model === "function" ? new model().__ai : model.__ai;
    const text = (input: unknown) => typeof input === "string" ? input.trim().slice(0, 2000) : "";
    const relevance = value?.botContext && value.botContext.relevance;
    if (relevance) {
        const { columns, daysBefore = 3, timeZone = "UTC" } = relevance;
        if (!Array.isArray(columns) || !columns.length || columns.length > 8 ||
            columns.some(key => typeof key !== "string" || !/^[a-zA-Z_][a-zA-Z0-9_]{0,99}$/.test(key) ||
                ["_id", "__proto__", "constructor", "prototype"].includes(key)) ||
            !Number.isInteger(daysBefore) || daysBefore < 1 || daysBefore > 30) throw new Error("Invalid bot relevance window");
        new Intl.DateTimeFormat("en", { timeZone });
        return { instructions: text(value?.instructions), recordContext: value?.recordContext === true,
            botContext: { instructions: text(value?.botContext && value.botContext.instructions),
                relevance: { columns: [...new Set(columns)], daysBefore, timeZone } } };
    }
    return { instructions: text(value?.instructions), recordContext: value?.recordContext === true, botContext: value?.botContext === false ? false
        : { instructions: text(value?.botContext?.instructions) } };
}
