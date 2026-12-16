"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PermissionResolver = void 0;
const UserPermissions_1 = require("./UserPermissions");
class PermissionSet extends (0, UserPermissions_1.UserPermissions)(class {
}) {
    constructor(permissions) {
        super();
        this.permissions = permissions;
    }
}
/** Build only from trusted sources for the current subject and resource. */
class PermissionResolver {
    constructor(sources) {
        this.sources = sources.map(source => ({
            name: source.name,
            allow: new PermissionSet(source.allow || []),
            deny: new PermissionSet(source.deny || []),
        }));
    }
    denied(key) {
        return this.sources.some(source => source.deny.can(key));
    }
    can(key) {
        return !!key && !this.denied(key) && this.sources.some(source => source.allow.can(key));
    }
    explain(key) {
        const deniedBy = this.sources.filter(source => source.deny.can(key)).map(source => source.name);
        const grantedBy = this.sources.filter(source => source.allow.can(key)).map(source => source.name);
        return { allowed: this.can(key), deniedBy, grantedBy };
    }
    /** Scope alternatives are combined within a mandatory tenant boundary.
     * Each filter must be supplied by a trusted server-side scope provider. */
    filter(boundary, scopes) {
        if (!Object.keys(boundary).length)
            throw new Error("Missing resource boundary.");
        const alternatives = Object.entries(scopes).filter(([key]) => this.can(key)).map(([, query]) => query);
        return { $and: [boundary, alternatives.length ? { $or: alternatives } : { _id: { $in: [] } }] };
    }
}
exports.PermissionResolver = PermissionResolver;
