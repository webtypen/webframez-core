import type { Membership } from "./Membership";
import { Model } from "../Database/Model";

export type AuthMembershipCondition = { field: string; operator: "=" | "!="; value: unknown };

export type AuthMembershipBinding = {
    user: { foreignKey: string; localKeys: readonly string[]; firstAvailable?: boolean };
    resource: { foreignKey: string; localKeys: readonly string[] };
};

/** Only server-loaded models and server-configured fields participate in authorization. */
export type AuthMembershipOptions = {
    model: typeof Model;
    bindings: readonly AuthMembershipBinding[];
    definition?: new () => Membership;
    allow?: (member: Model, resource: Model, user: Model) => boolean | Promise<boolean>;
    /** Optionally bind this membership to the environment selected by a federated session. */
    sessionEnvironmentKey?: string;
    conditions?: readonly AuthMembershipCondition[];
    userConditions?: readonly AuthMembershipCondition[];
    resourceConditions?: readonly AuthMembershipCondition[];
};

export type AuthMembershipContext<TMembership extends Model = Model, TResource extends Model = Model> = {
    membership: TMembership;
    resource: TResource;
};

/** Resolves fresh membership records without caching authorization between requests. */
export class AuthMembership {
    constructor(private readonly options: AuthMembershipOptions) {
        if (!options.model || !options.bindings?.length) throw new Error("Auth membership requires a model and bindings.");
        for (const binding of options.bindings) {
            if (!binding.user.foreignKey || !binding.resource.foreignKey
                || !binding.user.localKeys.length || !binding.resource.localKeys.length) {
                throw new Error("Auth membership requires user and resource reference fields.");
            }
        }
    }

    private matches(model: Model, conditions: readonly AuthMembershipCondition[] = []): boolean {
        return conditions.every(condition => condition.operator === "="
            ? model[condition.field] === condition.value : model[condition.field] !== condition.value);
    }

    matchesEnvironment(resource: Model, environment: string | null): boolean {
        const key = this.options.sessionEnvironmentKey;
        return !environment || !key || String(resource?.[key]) === environment;
    }

    /** List only resources referenced by the user's configured membership bindings.
     * Reuse find() for fresh authorization; enumeration is never an authorization cache.
     */
    async resources<TMembership extends Model = Model, TResource extends Model = Model>(user: Model, Resource: typeof Model): Promise<AuthMembershipContext<TMembership, TResource>[]> {
        if (!(user instanceof Model) || !this.matches(user, this.options.userConditions)) return [];
        const candidates = new Map<string, TResource>();
        for (const binding of this.options.bindings) {
            let ids = binding.user.localKeys.map(key => user[key]).filter(value => value !== null && value !== undefined && value !== "");
            if (binding.user.firstAvailable) ids = ids.slice(0, 1);
            if (!ids.length) continue;
            let query = this.options.model.where(binding.user.foreignKey, "=", { $in: ids });
            for (const condition of this.options.conditions || []) query = query.where(condition.field, condition.operator, condition.value);
            const memberships = await query.get() || [];
            const references = memberships.map((row: Model) => row[binding.resource.foreignKey]).filter((value: any) => value !== null && value !== undefined && value !== "");
            if (!references.length) continue;
            for (const field of binding.resource.localKeys) {
                // Bound individual queries even for accounts with many memberships.
                for (let offset = 0; offset < references.length; offset += 500) {
                    const resources = await Resource.where(field, "=", { $in: references.slice(offset, offset + 500) }).get() || [];
                    for (const resource of resources) {
                        const id = resource[resource.__primaryKey];
                        if (id !== null && id !== undefined) candidates.set(String(id), resource as TResource);
                    }
                }
            }
        }
        const result: AuthMembershipContext<TMembership, TResource>[] = [];
        for (const resource of candidates.values()) {
            const membership = await this.find<TMembership>(user, resource);
            if (membership) result.push({ membership, resource });
        }
        return result;
    }

    async find<TMembership extends Model = Model>(user: Model, resource: Model): Promise<TMembership | null> {
        if (!(user instanceof Model) || !(resource instanceof Model)
            || !this.matches(user, this.options.userConditions) || !this.matches(resource, this.options.resourceConditions)) return null;
        for (const binding of this.options.bindings) {
            let userIds = binding.user.localKeys.map(key => user[key]).filter(value => value !== null && value !== undefined && value !== "");
            if (binding.user.firstAvailable) userIds = userIds.slice(0, 1);
            const resourceIds = binding.resource.localKeys.map(key => resource[key]).filter(value => value !== null && value !== undefined && value !== "");
            // Missing references must never turn into an unbounded membership lookup.
            if (!userIds.length || !resourceIds.length) continue;
            let query = this.options.model.where(binding.user.foreignKey, "=", { $in: userIds })
                .where(binding.resource.foreignKey, "=", { $in: resourceIds });
            for (const condition of this.options.conditions || []) {
                query = query.where(condition.field, condition.operator, condition.value);
            }
            const membership = await query.first();
            if (membership) return !this.options.allow || await this.options.allow(membership, resource, user) ? membership as TMembership : null;
        }
        return null;
    }
}
