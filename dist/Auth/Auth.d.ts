import { CustomGuard, GuardClass, GuardReference, SessionGuardClass } from "./Guards";
import { Model } from "../Database/Model";
import type { Request } from "../Router/Request";
import type { Response } from "../Router/Response";
import { AuthScope, AuthScopeOptions, AuthOperation, AuthRouteOptions } from "./ModelAuth";
export type AuthConfig = {
    /** Disable automatic main creation; explicitly configured scopes remain available. */
    main?: boolean;
    default?: string;
    guards?: Record<string, GuardClass>;
    defaults?: Partial<AuthScopeOptions>;
    scopes?: Record<string, AuthScopeOptions>;
};
/** Application-wide registry of named browser-authentication scopes. */
export declare class AuthFacade {
    private readonly scopes;
    private initialized;
    init(): void;
    guardKey(guard?: GuardReference): string;
    guard(guard: SessionGuardClass): AuthScope;
    guard(guard: new () => CustomGuard): CustomGuard;
    guard(guard?: GuardReference): AuthScope | CustomGuard;
    scope(key?: string): AuthScope;
    revokeUserSessions(model: typeof Model, subject: string): Promise<void>;
    registerScope(key: string, config: Partial<AuthScopeOptions>): AuthScope;
}
export declare const Auth: AuthFacade;
export declare function authRoute(operation: AuthOperation, options: AuthRouteOptions): (req: Request, res: Response) => Promise<Response>;
