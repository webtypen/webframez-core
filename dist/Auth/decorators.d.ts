import type { Model } from "../Database/Model";
import type { Request } from "../Router/Request";
import type { Response } from "../Router/Response";
import { GuardReference } from "./Guards";
import type { Membership } from "./Membership";
import type { AuthContext, RequestAuthorization } from "./ModelAuth";
import { PolicyAction, PolicyClass } from "./Policy";
export type AuthenticatedRequest<T extends Model = Model> = Request & {
    user: T;
    auth: AuthContext<T> & RequestAuthorization;
};
type Middleware = (next: Function, reject: Function, req: Request, res: Response) => Promise<unknown>;
export declare function Authenticated(guard?: GuardReference): ClassDecorator & MethodDecorator;
export declare function Guest(guard?: GuardReference): ClassDecorator & MethodDecorator;
export declare function MemberOf(Type: new () => Membership): ClassDecorator & MethodDecorator;
export declare function UseMiddleware(...names: string[]): ClassDecorator & MethodDecorator;
export declare function Can(permission: string): ClassDecorator & MethodDecorator;
export declare function Can<T extends PolicyClass>(Type: T, action: PolicyAction<T>, input?: string): ClassDecorator & MethodDecorator;
/** Resolve class and method metadata once. Inherited checks accumulate and cannot be overridden away. */
export declare function controllerMiddleware(controller: Function, method: string): (Middleware | string)[];
export {};
