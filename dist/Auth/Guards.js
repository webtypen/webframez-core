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
var __rest = (this && this.__rest) || function (s, e) {
    var t = {};
    for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p) && e.indexOf(p) < 0)
        t[p] = s[p];
    if (s != null && typeof Object.getOwnPropertySymbols === "function")
        for (var i = 0, p = Object.getOwnPropertySymbols(s); i < p.length; i++) {
            if (e.indexOf(p[i]) < 0 && Object.prototype.propertyIsEnumerable.call(s, p[i]))
                t[p[i]] = s[p[i]];
        }
    return t;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.defineAuth = exports.DeviceGuard = exports.ApiKeyGuard = exports.CustomGuard = exports.CookieGuard = exports.BearerGuard = exports.SessionGuard = void 0;
const AuthSecurity_1 = require("./AuthSecurity");
function seconds(value) {
    if (typeof value === "number")
        return (0, AuthSecurity_1.authLifetime)(value, 0);
    const match = /^(\d+)(s|m|h|d)$/.exec(value);
    if (!match)
        throw new Error("Invalid auth duration. Use positive seconds or a duration such as 15m.");
    const units = { s: 1, m: 60, h: 3600, d: 86400 };
    return (0, AuthSecurity_1.authLifetime)(Number(match[1]) * units[match[2]], 0);
}
class SessionGuard {
    configuration() {
        const _a = this.session || {}, { access, idle, lifetime } = _a, session = __rest(_a, ["access", "idle", "lifetime"]);
        if (access !== undefined)
            session.accessTokenSeconds = seconds(access);
        if (idle !== undefined)
            session.idleTimeoutSeconds = idle === false ? false : seconds(idle);
        if (lifetime !== undefined)
            session.sessionSeconds = seconds(lifetime);
        const memberships = {};
        for (const [name, Type] of Object.entries(this.memberships || {}))
            memberships[name] = new Type().configuration();
        return Object.assign(Object.assign(Object.assign(Object.assign(Object.assign(Object.assign(Object.assign(Object.assign({}, this.options), { model: this.model, transport: this.transport, session, memberships }), (this.origin ? { origin: this.origin } : {})), (this.audience ? { audience: this.audience } : {})), (this.locale ? { locale: this.locale } : {})), (this.allowUser ? { isUserAllowed: (user) => this.allowUser(user) } : {})), (this.allowSession ? { isSessionAllowed: (s, user) => this.allowSession(s, user) } : {})), (this.can ? { can: this.can.bind(this) } : {}));
    }
}
exports.SessionGuard = SessionGuard;
class BearerGuard extends SessionGuard {
    constructor() {
        super(...arguments);
        this.transport = "bearer";
    }
}
exports.BearerGuard = BearerGuard;
class CookieGuard extends SessionGuard {
    constructor() {
        super(...arguments);
        this.transport = "cookie";
    }
}
exports.CookieGuard = CookieGuard;
/** Request-only guards never create a browser session or expose password routes. */
class CustomGuard {
}
exports.CustomGuard = CustomGuard;
class ApiKeyGuard extends CustomGuard {
    authenticate(req) {
        return __awaiter(this, void 0, void 0, function* () {
            const key = (0, AuthSecurity_1.authHeader)(req, "x-api-key").trim();
            return key ? this.verify(key, req) : null;
        });
    }
}
exports.ApiKeyGuard = ApiKeyGuard;
class DeviceGuard extends CustomGuard {
    authenticate(req) {
        return __awaiter(this, void 0, void 0, function* () {
            const device = (0, AuthSecurity_1.authHeader)(req, "x-device-id").trim();
            const token = (0, AuthSecurity_1.authHeader)(req, "x-device-token").trim();
            return device && token ? this.verify(device, token, req) : null;
        });
    }
}
exports.DeviceGuard = DeviceGuard;
function defineAuth(config) {
    const scopes = Object.create(null);
    const types = new Set();
    for (const [name, Type] of Object.entries(config.guards)) {
        if (!/^[\w-]+$/.test(name) || types.has(Type))
            throw new Error("Invalid or duplicate guard: " + name);
        types.add(Type);
        if (Type.prototype instanceof CustomGuard)
            continue;
        const guard = new Type();
        if (!(guard instanceof SessionGuard))
            throw new Error("Invalid session guard: " + name);
        scopes[name] = guard.configuration();
    }
    if (!Object.prototype.hasOwnProperty.call(config.guards, config.default))
        throw new Error("Unknown default guard.");
    return Object.assign(Object.assign({}, config), { scopes: scopes, main: false });
}
exports.defineAuth = defineAuth;
