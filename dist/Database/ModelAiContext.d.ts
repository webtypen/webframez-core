/** Server-owned model guidance. Never populate this from persisted fields or request data. */
export type ModelAiContext = {
    instructions?: string;
    botContext?: false | {
        instructions?: string;
        /** Indexed date columns. Only registered, authorized bot sources are scheduled. */
        relevance?: {
            columns: readonly string[];
            daysBefore?: number;
            timeZone?: string;
        };
    };
    /** Explicit opt-in for private per-record AI notes and ignore preferences. */
    recordContext?: boolean;
};
/** Small reusable model description for agents; no schema/data reads. */
export declare function modelAiContext(model: {
    __ai?: ModelAiContext;
} | (new () => {
    __ai?: ModelAiContext;
})): ModelAiContext;
