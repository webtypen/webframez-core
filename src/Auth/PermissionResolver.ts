import { UserPermissions } from "./UserPermissions";

export type PermissionSource = {
    name: string;
    allow?: readonly string[];
    deny?: readonly string[];
};

class PermissionSet extends UserPermissions(class {}) {
    constructor(readonly permissions: readonly string[]) {
        super();
    }
}

/** Build only from trusted sources for the current subject and resource. */
export class PermissionResolver {
    private readonly sources: { name: string; allow: PermissionSet; deny: PermissionSet }[];

    constructor(sources: readonly PermissionSource[]) {
        this.sources = sources.map(source => ({
            name: source.name,
            allow: new PermissionSet(source.allow || []),
            deny: new PermissionSet(source.deny || []),
        }));
    }

    denied(key: string) {
        return this.sources.some(source => source.deny.can(key));
    }

    can(key: string) {
        return !!key && !this.denied(key) && this.sources.some(source => source.allow.can(key));
    }

    explain(key: string) {
        const deniedBy = this.sources.filter(source => source.deny.can(key)).map(source => source.name);
        const grantedBy = this.sources.filter(source => source.allow.can(key)).map(source => source.name);
        return { allowed: this.can(key), deniedBy, grantedBy };
    }

    /** Scope alternatives are combined within a mandatory tenant boundary.
     * Each filter must be supplied by a trusted server-side scope provider. */
    filter(boundary: Record<string, unknown>, scopes: Record<string, Record<string, unknown>>) {
        if (!Object.keys(boundary).length) throw new Error("Missing resource boundary.");
        const alternatives = Object.entries(scopes).filter(([key]) => this.can(key)).map(([, query]) => query);
        return { $and: [boundary, alternatives.length ? { $or: alternatives } : { _id: { $in: [] } }] };
    }
}
