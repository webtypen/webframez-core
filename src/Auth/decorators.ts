import type { Model } from "../Database/Model";
import type { Request } from "../Router/Request";
import type { Response } from "../Router/Response";
import { Auth } from "./Auth";
import { AuthUnavailableError } from "./AuthUnavailableError";
import { CustomGuard, GuardReference } from "./Guards";
import type { Membership } from "./Membership";
import type { AuthContext, RequestAuthorization } from "./ModelAuth";
import { AuthorizationError, Policy, PolicyAction, PolicyClass } from "./Policy";
import { WebAuthError } from "./WebAuth";

export type AuthenticatedRequest<T extends Model = Model> = Request & {
    user: T;
    auth: AuthContext<T> & RequestAuthorization;
};

type Requirement =
    | { kind: "auth" | "guest"; guard?: GuardReference }
    | { kind: "membership"; Type: new () => Membership }
    | { kind: "middleware"; names: string[] }
    | { kind: "permission"; permission: string }
    | { kind: "policy"; Type: PolicyClass; action: string; input?: string };

type Middleware = (next: Function, reject: Function, req: Request, res: Response) => Promise<unknown>;

const metadata = new WeakMap<Function, Map<string | symbol | undefined, Requirement[]>>();

function requires(rule: Requirement): ClassDecorator & MethodDecorator {
    return (target: object, key?: string | symbol) => {
        if (typeof target === "function" && key !== undefined) throw new Error("Decorate instance methods only.");
        const ctor = typeof target === "function" ? target : target.constructor;
        const methods = metadata.get(ctor) || new Map();
        methods.set(key, [rule, ...(methods.get(key) || [])]);
        metadata.set(ctor, methods);
    };
}

export function Authenticated(guard?: GuardReference) {
    return requires({ kind: "auth", guard });
}

export function Guest(guard?: GuardReference) {
    return requires({ kind: "guest", guard });
}

export function MemberOf(Type: new () => Membership) {
    return requires({ kind: "membership", Type });
}

export function UseMiddleware(...names: string[]) {
    if (!names.length || names.some(name => !name.trim())) throw new Error("Expected middleware names.");
    return requires({ kind: "middleware", names });
}

export function Can(permission: string): ClassDecorator & MethodDecorator;
export function Can<T extends PolicyClass>(Type: T, action: PolicyAction<T>, input?: string): ClassDecorator & MethodDecorator;
export function Can(Type: string | PolicyClass, action?: string, input?: string) {
    if (typeof Type === "string") return requires({ kind: "permission", permission: Type });
    if (!action || (input !== undefined && !/^(body|params|query)\.[\w-]+$/.test(input))) throw new Error("Invalid policy action or input.");
    return requires({ kind: "policy", Type, action, input });
}

function check(work: (req: Request, res: Response) => Promise<void>): Middleware {
    return async (next, reject, req, res) => {
        if (req.method === "OPTIONS" && !req.skipOptionsForward) return next(true);
        res.header("Cache-Control", "no-store");
        try {
            await work(req, res);
        } catch (error) {
            if (error instanceof AuthUnavailableError) return reject(503, error.response());
            if (error instanceof WebAuthError) return reject(error.status, { status: "error", code: error.status === 401 ? "unauthorized" : "invalid_csrf" });
            if ((error as any)?.status === 400) return reject(400, { status: "error", code: "invalid_input" });
            if (error instanceof AuthorizationError || (error as any)?.status === 403) return reject(403, { status: "error", code: "forbidden" });
            throw error;
        }
        return next(true);
    };
}

/** Resolve class and method metadata once. Inherited checks accumulate and cannot be overridden away. */
export function controllerMiddleware(controller: Function, method: string): (Middleware | string)[] {
    const rules: Requirement[] = [];
    for (let ctor = controller; ctor && ctor !== Function.prototype; ctor = Object.getPrototypeOf(ctor)) {
        const entries = metadata.get(ctor);
        if (entries) rules.unshift(...(entries.get(undefined) || []), ...(entries.get(method) || []));
    }
    const result: (Middleware | string)[] = [];
    const guards = rules.filter((r): r is Extract<Requirement, { kind: "auth" | "guest" }> => r.kind === "auth" || r.kind === "guest");
    const checks = rules.filter(rule => rule.kind === "membership" || rule.kind === "permission" || rule.kind === "policy");
    const selected = guards[0];
    if (guards.some(rule => rule.kind !== selected.kind || rule.guard !== selected.guard) || (checks.length && selected?.kind === "guest")) {
        throw new Error("Conflicting controller authentication requirements.");
    }
    const reference = selected?.guard;
    if (selected || checks.length) {
        result.push(check(async (req, res) => {
            const guard = Auth.guard(reference);
            const custom = guard instanceof CustomGuard;
            const user = custom ? await guard.authenticate(req) : (await guard.resolve(req, res))?.user;
            if (selected?.kind === "guest") {
                if (user) throw new AuthorizationError();
                return;
            }
            if (!user) throw new WebAuthError(401, "Unauthorized");
            req.user = user;
        }));
    }
    for (const rule of rules) if (rule.kind === "middleware") result.push(...rule.names);
    for (const rule of checks) {
        if (rule.kind !== "membership") continue;
        result.push(check(async req => {
            const scope = Auth.guard(reference);
            if (scope instanceof CustomGuard) throw new AuthorizationError();
            const entry = Object.entries(scope.configuration.memberships || {}).find(([, binding]) => binding.definition === rule.Type);
            if (!entry || await new rule.Type().authorize(req, scope, entry[0]) !== true) throw new AuthorizationError();
        }));
    }
    for (const rule of checks) {
        if (rule.kind === "permission") result.push(check(async req => {
            const guard = Auth.guard(reference);
            const can = guard instanceof CustomGuard ? guard.can?.bind(guard) : guard.configuration.can;
            if (!rule.permission || await can?.(req, rule.permission) !== true) throw new AuthorizationError();
        }));
        if (rule.kind === "policy") result.push(check(async req => {
            const args = [];
            if (rule.input) {
                const [source, field] = rule.input.split(".");
                if (!req[source] || !Object.prototype.hasOwnProperty.call(req[source], field)) throw new AuthorizationError();
                args.push(req[source][field]);
            }
            await Policy.authorize(req, rule.Type, rule.action, ...args);
        }));
    }
    return result;
}
