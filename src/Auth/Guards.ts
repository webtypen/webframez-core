import type { Request } from "../Router/Request";
import type { Model } from "../Database/Model";
import type { AuthConfig } from "./Auth";
import type { AuthScopeOptions } from "./ModelAuth";
import type { AuthSession } from "./SessionAuth";
import { authHeader, authLifetime } from "./AuthSecurity";
import { Membership } from "./Membership";

type Duration = number | string;
type GuardSession = AuthScopeOptions["session"] & { access?: Duration; idle?: Duration | false; lifetime?: Duration };

function seconds(value: Duration) {
    if (typeof value === "number") return authLifetime(value, 0);
    const match = /^(\d+)(s|m|h|d)$/.exec(value);
    if (!match) throw new Error("Invalid auth duration. Use positive seconds or a duration such as 15m.");
    const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
    return authLifetime(Number(match[1]) * units[match[2]], 0);
}

export abstract class SessionGuard<T extends Model = Model> {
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

    configuration(): AuthScopeOptions {
        const { access, idle, lifetime, ...session } = this.session || {};
        if (access !== undefined) session.accessTokenSeconds = seconds(access);
        if (idle !== undefined) session.idleTimeoutSeconds = idle === false ? false : seconds(idle);
        if (lifetime !== undefined) session.sessionSeconds = seconds(lifetime);
        const memberships: NonNullable<AuthScopeOptions["memberships"]> = {};
        for (const [name, Type] of Object.entries(this.memberships || {})) memberships[name] = new Type().configuration();
        return {
            ...this.options, model: this.model, transport: this.transport, session, memberships,
            ...(this.origin ? { origin: this.origin } : {}),
            ...(this.audience ? { audience: this.audience } : {}),
            ...(this.locale ? { locale: this.locale } : {}),
            ...(this.allowUser ? { isUserAllowed: (user: Model) => this.allowUser!(user as T) } : {}),
            ...(this.allowSession ? { isSessionAllowed: (s: AuthSession, user: Model) => this.allowSession!(s, user as T) } : {}),
            ...(this.can ? { can: this.can.bind(this) } : {}),
        };
    }
}

export abstract class BearerGuard<T extends Model = Model> extends SessionGuard<T> {
    readonly transport = "bearer" as const;
}

export abstract class CookieGuard<T extends Model = Model> extends SessionGuard<T> {
    readonly transport = "cookie" as const;
}

/** Request-only guards never create a browser session or expose password routes. */
export abstract class CustomGuard<T = unknown> {
    abstract authenticate(req: Request): Promise<T | null>;
    can?(req: Request, permission: string): boolean | Promise<boolean>;
}

export abstract class ApiKeyGuard<T = unknown> extends CustomGuard<T> {
    abstract verify(key: string, req: Request): Promise<T | null>;

    async authenticate(req: Request) {
        const key = authHeader(req, "x-api-key").trim();
        return key ? this.verify(key, req) : null;
    }
}

export abstract class DeviceGuard<T = unknown> extends CustomGuard<T> {
    abstract verify(deviceId: string, credential: string, req: Request): Promise<T | null>;

    async authenticate(req: Request) {
        const device = authHeader(req, "x-device-id").trim();
        const token = authHeader(req, "x-device-token").trim();
        return device && token ? this.verify(device, token, req) : null;
    }
}

export type SessionGuardClass = new () => SessionGuard<any>;
export type GuardClass = SessionGuardClass | (new () => CustomGuard);
export type GuardReference = string | GuardClass;

type DefinedScopes<T extends Record<string, GuardClass>> = {
    [K in keyof T as T[K] extends SessionGuardClass ? K : never]: AuthScopeOptions & (
        InstanceType<T[K]> extends { session: infer S }
            ? { session: NonNullable<AuthScopeOptions["session"]> & Omit<S, "access" | "idle" | "lifetime"> }
            : {}
    );
};

export function defineAuth<T extends Record<string, GuardClass>>(config: {
    default: keyof T & string;
    guards: T;
    defaults?: AuthConfig["defaults"];
}) {
    const scopes: Record<string, AuthScopeOptions> = Object.create(null);
    const types = new Set<GuardClass>();
    for (const [name, Type] of Object.entries(config.guards)) {
        if (!/^[\w-]+$/.test(name) || types.has(Type)) throw new Error("Invalid or duplicate guard: " + name);
        types.add(Type);
        if (Type.prototype instanceof CustomGuard) continue;
        const guard = new Type();
        if (!(guard instanceof SessionGuard)) throw new Error("Invalid session guard: " + name);
        scopes[name] = guard.configuration();
    }
    if (!Object.prototype.hasOwnProperty.call(config.guards, config.default)) throw new Error("Unknown default guard.");
    return { ...config, scopes: scopes as DefinedScopes<T>, main: false };
}
