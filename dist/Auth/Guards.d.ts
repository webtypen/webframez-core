import type { Request } from "../Router/Request";
import type { Model } from "../Database/Model";
import type { AuthConfig } from "./Auth";
import type { AuthScopeOptions } from "./ModelAuth";
import type { AuthSession } from "./SessionAuth";
import { Membership } from "./Membership";
type Duration = number | string;
type GuardSession = AuthScopeOptions["session"] & {
    access?: Duration;
    idle?: Duration | false;
    lifetime?: Duration;
};
export declare abstract class SessionGuard<T extends Model = Model> {
    abstract model: typeof Model;
    abstract readonly transport: "cookie" | "bearer";
    audience?: string;
    origin?: string;
    locale?: "de" | "en";
    session?: GuardSession;
    options?: Omit<AuthScopeOptions, "model" | "transport" | "session" | "memberships">;
    memberships?: Record<string, new () => Membership>;
    allowUser?(user: T): boolean | Promise<boolean>;
    allowSession?(session: AuthSession, user: T): boolean | Promise<boolean>;
    can?(req: Request, permission: string): boolean | Promise<boolean>;
    configuration(): AuthScopeOptions;
}
export declare abstract class BearerGuard<T extends Model = Model> extends SessionGuard<T> {
    readonly transport: "bearer";
}
export declare abstract class CookieGuard<T extends Model = Model> extends SessionGuard<T> {
    readonly transport: "cookie";
}
/** Request-only guards never create a browser session or expose password routes. */
export declare abstract class CustomGuard<T = unknown> {
    abstract authenticate(req: Request): Promise<T | null>;
    can?(req: Request, permission: string): boolean | Promise<boolean>;
}
export declare abstract class ApiKeyGuard<T = unknown> extends CustomGuard<T> {
    abstract verify(key: string, req: Request): Promise<T | null>;
    authenticate(req: Request): Promise<T | null>;
}
export declare abstract class DeviceGuard<T = unknown> extends CustomGuard<T> {
    abstract verify(deviceId: string, credential: string, req: Request): Promise<T | null>;
    authenticate(req: Request): Promise<T | null>;
}
export type SessionGuardClass = new () => SessionGuard<any>;
export type GuardClass = SessionGuardClass | (new () => CustomGuard);
export type GuardReference = string | GuardClass;
type DefinedScopes<T extends Record<string, GuardClass>> = {
    [K in keyof T as T[K] extends SessionGuardClass ? K : never]: AuthScopeOptions & (InstanceType<T[K]> extends {
        session: infer S;
    } ? {
        session: NonNullable<AuthScopeOptions["session"]> & Omit<S, "access" | "idle" | "lifetime">;
    } : {});
};
export declare function defineAuth<T extends Record<string, GuardClass>>(config: {
    default: keyof T & string;
    guards: T;
    defaults?: AuthConfig["defaults"];
}): {
    scopes: DefinedScopes<T>;
    main: boolean;
    default: keyof T & string;
    guards: T;
    defaults?: AuthConfig["defaults"];
};
export {};
