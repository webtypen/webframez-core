import type { Model } from "../Database/Model";
import type { Request } from "../Router/Request";
import type { AuthScope } from "./ModelAuth";
import type { AuthMembershipOptions } from "./AuthMembership";
/** The request supplies only an ID. Resource and membership must both come from server queries. */
export declare abstract class Membership<T extends Model = Model> {
    abstract model: typeof Model;
    resource?: typeof Model;
    userKey: string;
    resourceKey: string;
    input?: string;
    options?: Partial<Omit<AuthMembershipOptions, "model">>;
    allow?(member: T, resource: Model, user: Model): boolean | Promise<boolean>;
    configuration(): AuthMembershipOptions;
    authorize(req: Request, scope: AuthScope, name: string): Promise<boolean>;
}
