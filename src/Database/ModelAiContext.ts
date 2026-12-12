/** Server-owned model guidance. Never populate this from persisted fields or request data. */
export type ModelAiContext = {
    instructions?: string;
    botContext?: false | { instructions?: string };
    /** Explicit opt-in for private per-record AI notes and ignore preferences. */
    recordContext?: boolean;
};

/** Small reusable model description for agents; no schema/data reads. */
export function modelAiContext(model: { __ai?: ModelAiContext } | (new () => { __ai?: ModelAiContext })): ModelAiContext {
    const value = typeof model === "function" ? new model().__ai : model.__ai;
    const text = (input: unknown) => typeof input === "string" ? input.trim().slice(0, 2000) : "";
    return { instructions: text(value?.instructions), recordContext: value?.recordContext === true, botContext: value?.botContext === false ? false
        : { instructions: text(value?.botContext?.instructions) } };
}
