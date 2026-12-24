"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.controllerMiddleware = exports.Can = exports.UseMiddleware = exports.MemberOf = exports.Guest = exports.Authenticated = void 0;
const Auth_1 = require("./Auth");
const AuthUnavailableError_1 = require("./AuthUnavailableError");
const Guards_1 = require("./Guards");
const Policy_1 = require("./Policy");
const WebAuth_1 = require("./WebAuth");
const metadata = new WeakMap();
function requires(rule) {
    return (target, key) => {
        if (typeof target === "function" && key !== undefined)
            throw new Error("Decorate instance methods only.");
        const ctor = typeof target === "function" ? target : target.constructor;
        const methods = metadata.get(ctor) || new Map();
        methods.set(key, [rule, ...(methods.get(key) || [])]);
        metadata.set(ctor, methods);
    };
}
function Authenticated(guard) {
    return requires({ kind: "auth", guard });
}
exports.Authenticated = Authenticated;
function Guest(guard) {
    return requires({ kind: "guest", guard });
}
exports.Guest = Guest;
function MemberOf(Type) {
    return requires({ kind: "membership", Type });
}
exports.MemberOf = MemberOf;
function UseMiddleware(...names) {
    if (!names.length || names.some(name => !name.trim()))
        throw new Error("Expected middleware names.");
    return requires({ kind: "middleware", names });
}
exports.UseMiddleware = UseMiddleware;
function Can(Type, action, input) {
    if (typeof Type === "string")
        return requires({ kind: "permission", permission: Type });
    if (!action || (input !== undefined && !/^(body|params|query)\.[\w-]+$/.test(input)))
        throw new Error("Invalid policy action or input.");
    return requires({ kind: "policy", Type, action, input });
}
exports.Can = Can;
function check(work) {
    return (next, reject, req, res) => __awaiter(this, void 0, void 0, function* () {
        if (req.method === "OPTIONS" && !req.skipOptionsForward)
            return next(true);
        res.header("Cache-Control", "no-store");
        try {
            yield work(req, res);
        }
        catch (error) {
            if (error instanceof AuthUnavailableError_1.AuthUnavailableError)
                return reject(503, error.response());
            if (error instanceof WebAuth_1.WebAuthError)
                return reject(error.status, { status: "error", code: error.status === 401 ? "unauthorized" : "invalid_csrf" });
            if ((error === null || error === void 0 ? void 0 : error.status) === 400)
                return reject(400, { status: "error", code: "invalid_input" });
            if (error instanceof Policy_1.AuthorizationError || (error === null || error === void 0 ? void 0 : error.status) === 403)
                return reject(403, { status: "error", code: "forbidden" });
            throw error;
        }
        return next(true);
    });
}
/** Resolve class and method metadata once. Inherited checks accumulate and cannot be overridden away. */
function controllerMiddleware(controller, method) {
    const rules = [];
    for (let ctor = controller; ctor && ctor !== Function.prototype; ctor = Object.getPrototypeOf(ctor)) {
        const entries = metadata.get(ctor);
        if (entries)
            rules.unshift(...(entries.get(undefined) || []), ...(entries.get(method) || []));
    }
    const result = [];
    const guards = rules.filter((r) => r.kind === "auth" || r.kind === "guest");
    const checks = rules.filter(rule => rule.kind === "membership" || rule.kind === "permission" || rule.kind === "policy");
    const selected = guards[0];
    if (guards.some(rule => rule.kind !== selected.kind || rule.guard !== selected.guard) || (checks.length && (selected === null || selected === void 0 ? void 0 : selected.kind) === "guest")) {
        throw new Error("Conflicting controller authentication requirements.");
    }
    const reference = selected === null || selected === void 0 ? void 0 : selected.guard;
    if (selected || checks.length) {
        result.push(check((req, res) => __awaiter(this, void 0, void 0, function* () {
            var _a;
            const guard = Auth_1.Auth.guard(reference);
            const custom = guard instanceof Guards_1.CustomGuard;
            const user = custom ? yield guard.authenticate(req) : (_a = (yield guard.resolve(req, res))) === null || _a === void 0 ? void 0 : _a.user;
            if ((selected === null || selected === void 0 ? void 0 : selected.kind) === "guest") {
                if (user)
                    throw new Policy_1.AuthorizationError();
                return;
            }
            if (!user)
                throw new WebAuth_1.WebAuthError(401, "Unauthorized");
            req.user = user;
        })));
    }
    for (const rule of rules)
        if (rule.kind === "middleware")
            result.push(...rule.names);
    for (const rule of checks) {
        if (rule.kind !== "membership")
            continue;
        result.push(check((req) => __awaiter(this, void 0, void 0, function* () {
            const scope = Auth_1.Auth.guard(reference);
            if (scope instanceof Guards_1.CustomGuard)
                throw new Policy_1.AuthorizationError();
            const entry = Object.entries(scope.configuration.memberships || {}).find(([, binding]) => binding.definition === rule.Type);
            if (!entry || (yield new rule.Type().authorize(req, scope, entry[0])) !== true)
                throw new Policy_1.AuthorizationError();
        })));
    }
    for (const rule of checks) {
        if (rule.kind === "permission")
            result.push(check((req) => __awaiter(this, void 0, void 0, function* () {
                var _b;
                const guard = Auth_1.Auth.guard(reference);
                const can = guard instanceof Guards_1.CustomGuard ? (_b = guard.can) === null || _b === void 0 ? void 0 : _b.bind(guard) : guard.configuration.can;
                if (!rule.permission || (yield (can === null || can === void 0 ? void 0 : can(req, rule.permission))) !== true)
                    throw new Policy_1.AuthorizationError();
            })));
        if (rule.kind === "policy")
            result.push(check((req) => __awaiter(this, void 0, void 0, function* () {
                const args = [];
                if (rule.input) {
                    const [source, field] = rule.input.split(".");
                    if (!req[source] || !Object.prototype.hasOwnProperty.call(req[source], field))
                        throw new Policy_1.AuthorizationError();
                    args.push(req[source][field]);
                }
                yield Policy_1.Policy.authorize(req, rule.Type, rule.action, ...args);
            })));
    }
    return result;
}
exports.controllerMiddleware = controllerMiddleware;
