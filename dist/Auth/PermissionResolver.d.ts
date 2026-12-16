export type PermissionSource = {
    name: string;
    allow?: readonly string[];
    deny?: readonly string[];
};
/** Build only from trusted sources for the current subject and resource. */
export declare class PermissionResolver {
    private readonly sources;
    constructor(sources: readonly PermissionSource[]);
    denied(key: string): boolean;
    can(key: string): boolean;
    explain(key: string): {
        allowed: boolean;
        deniedBy: string[];
        grantedBy: string[];
    };
    /** Scope alternatives are combined within a mandatory tenant boundary.
     * Each filter must be supplied by a trusted server-side scope provider. */
    filter(boundary: Record<string, unknown>, scopes: Record<string, Record<string, unknown>>): {
        $and: Record<string, unknown>[];
    };
}
