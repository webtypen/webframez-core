import type { Model } from "../Database/Model";
import type { Request } from "../Router/Request";
import type { AuthScope } from "./ModelAuth";
import type { AuthMembershipOptions } from "./AuthMembership";

/** The request supplies only an ID. Resource and membership must both come from server queries. */
export abstract class Membership<T extends Model = Model> {
    abstract model: typeof Model;
    resource?: typeof Model;
    userKey = "_user";
    resourceKey = "_resource";
    input?: string;
    options?: Partial<Omit<AuthMembershipOptions, "model">>;
    allow?(member: T, resource: Model, user: Model): boolean | Promise<boolean>;

    configuration(): AuthMembershipOptions {
        return {
            model: this.model,
            bindings: [{ user: { foreignKey: this.userKey, localKeys: ["_id"] }, resource: { foreignKey: this.resourceKey, localKeys: ["_id"] } }],
            sessionEnvironmentKey: "_id",
            ...this.options,
            definition: this.constructor as new () => Membership,
            ...(this.allow ? { allow: (member, resource, user) => this.allow!(member as T, resource, user) } : {}),
        };
    }

    async authorize(req: Request, scope: AuthScope, name: string): Promise<boolean> {
        if (!this.resource) throw new Error("Membership requires a resource or an authorize implementation.");
        const field = this.input || this.resourceKey;
        const value = req.params?.[field] ?? req.body?.[field] ?? req.query?.[field];
        if (typeof value !== "string" || !value) return false;
        const id = await this.resource.objectId(value, { noExceptions: true });
        if (id == null) return false;
        const resource = await this.resource.where("_id", "=", id).first();
        return !!resource && !!await scope.authorizeMembership(req, name, resource);
    }
}
