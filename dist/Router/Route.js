"use strict";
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
exports.Route = exports.RouteFacade = void 0;
const routing_1 = require("../routing");
const Router_1 = require("./Router");
const DataBuilderRoute_1 = require("../DataBuilder/DataBuilderRoute");
const Auth_1 = require("../Auth/Auth");
class RouteFacade {
    constructor() {
        this.tempGroupPrefix = null;
        this.tempGroupMiddleware = null;
        this.tempGroupDomains = null;
        this.registerWithGroupContext = (method, path, component, options) => {
            const mergedOptions = Object.assign({}, (options ? options : {}));
            const middlewareFromGroup = this.normalizeStringArray(this.tempGroupMiddleware);
            const middlewareFromRoute = this.normalizeStringArray(options && options.middleware ? options.middleware : []);
            const domainsFromGroup = this.normalizeStringArray(this.tempGroupDomains);
            const domainsFromRoute = this.normalizeStringArray(options && options.domains ? options.domains : []);
            const mergedMiddleware = [...middlewareFromGroup, ...middlewareFromRoute];
            if (mergedMiddleware.length > 0) {
                mergedOptions.middleware = Array.from(new Set(mergedMiddleware));
            }
            const mergedDomains = [...domainsFromGroup, ...domainsFromRoute];
            if (mergedDomains.length > 0) {
                mergedOptions.domains = Array.from(new Set(mergedDomains));
            }
            Router_1.Router.register(method, (this.tempGroupPrefix ? this.tempGroupPrefix : "") + path, component, mergedOptions);
        };
    }
    get basename() { return Router_1.Router.basename || ""; }
    /** Public application URL, including the configured router basename. */
    path(value) { return (0, routing_1.appPath)(value, this.basename); }
    relativePath(value) { return (0, routing_1.appRelativePath)(value, this.basename); }
    normalizeStringArray(values) {
        if (!Array.isArray(values)) {
            return [];
        }
        return values
            .filter((value) => typeof value === "string" && value.trim() !== "")
            .map((value) => value.trim());
    }
    /**
     * Register a custom route-method on the Route facade.
     * Allows optional packages to add framework-specific route helpers.
     */
    extend(name, factory) {
        if (!name || name.trim() === "") {
            throw new Error("Route.extend requires a non-empty method name");
        }
        if (name in this && typeof this[name] === "function") {
            throw new Error("Route method '" + name + "' already exists");
        }
        if (!factory || typeof factory !== "function") {
            throw new Error("Route.extend requires a factory function");
        }
        this[name] = factory(this);
        return this;
    }
    /**
     * Register a GET-Method
     *
     * @param path
     * @param component
     * @param options
     */
    get(path, component, options) {
        this.registerWithGroupContext("GET", path, component, options);
    }
    /** Register a HEAD route, for metadata without a response body. */
    head(path, component, options) {
        this.registerWithGroupContext("HEAD", path, component, options);
    }
    /** Register the existing DataBuilder POST protocol with request-local configuration. */
    databuilder(path, options = {}) {
        this.registerWithGroupContext("POST", path, (0, DataBuilderRoute_1.dataBuilderRoute)(options), { middleware: options.middleware, domains: options.domains });
    }
    /** Register CSRF, model login, logout and refresh using the browser auth contract. */
    auth(prefix, options = {}) {
        const { guard, auth = Auth_1.Auth.guardKey(guard), loginPath, loginResponse, middleware, domains } = options, overrides = __rest(options, ["guard", "auth", "loginPath", "loginResponse", "middleware", "domains"]);
        if (guard && options.auth && auth !== Auth_1.Auth.guardKey(guard))
            throw new Error("Conflicting route guards.");
        if (guard)
            Auth_1.Auth.scope(auth);
        if (typeof auth !== "string" || !/^[A-Za-z0-9_-]+$/.test(auth))
            throw new Error("Route.auth expects an auth scope key.");
        if (Object.keys(overrides).length) {
            Auth_1.Auth.registerScope(auth, overrides);
        }
        const base = prefix.replace(/\/+$/, "");
        Auth_1.Auth.scope(auth).configureRoutes(base, loginPath);
        const registration = { middleware: options.middleware, domains: options.domains };
        this.get(`${base}/csrf`, (0, Auth_1.authRoute)("csrf", options), registration);
        this.post(options.loginPath || `${base}/login`, (0, Auth_1.authRoute)("login", options), registration);
        this.post(`${base}/logout`, (0, Auth_1.authRoute)("logout", options), registration);
        this.post(`${base}/refresh`, (0, Auth_1.authRoute)("refresh", options), registration);
    }
    /**
     * Register a POST-Method
     *
     * @param path
     * @param component
     * @param options
     */
    post(path, component, options) {
        this.registerWithGroupContext("POST", path, component, options);
    }
    /**
     * Register a PUT-Method
     *
     * @param path
     * @param component
     * @param options
     */
    put(path, component, options) {
        this.registerWithGroupContext("PUT", path, component, options);
    }
    /**
     * Register a PATCH-Method
     *
     * @param path
     * @param component
     * @param options
     */
    patch(path, component, options) {
        this.registerWithGroupContext("PATCH", path, component, options);
    }
    /**
     * Register a DELETE-Method
     *
     * @param path
     * @param component
     * @param options
     */
    delete(path, component, options) {
        this.registerWithGroupContext("DELETE", path, component, options);
    }
    group(config, children) {
        // Handle group prefix
        const tempGroupPrefixBefore = this.tempGroupPrefix ? this.tempGroupPrefix + "" : null;
        const tempGroupMiddlewareBefore = this.tempGroupMiddleware && this.tempGroupMiddleware.length > 0 ? [...this.tempGroupMiddleware] : null;
        const tempGroupDomainsBefore = this.tempGroupDomains && this.tempGroupDomains.length > 0 ? [...this.tempGroupDomains] : null;
        if (config && config.prefix && config.prefix.trim() !== "") {
            this.tempGroupPrefix = (this.tempGroupPrefix ? this.tempGroupPrefix : "") + config.prefix;
        }
        // Handle group middleware
        const groupMiddleware = this.normalizeStringArray(config && config.middleware ? config.middleware : []);
        if (groupMiddleware.length > 0) {
            if (!this.tempGroupMiddleware || this.tempGroupMiddleware.length === 0) {
                this.tempGroupMiddleware = [...groupMiddleware];
            }
            else {
                this.tempGroupMiddleware = [...new Set([...this.tempGroupMiddleware, ...groupMiddleware])];
            }
        }
        // Handle group domains
        const groupDomains = this.normalizeStringArray(config && config.domains ? config.domains : []);
        if (groupDomains.length > 0) {
            if (!this.tempGroupDomains || this.tempGroupDomains.length === 0) {
                this.tempGroupDomains = [...groupDomains];
            }
            else {
                this.tempGroupDomains = [...new Set([...this.tempGroupDomains, ...groupDomains])];
            }
        }
        // Handle children / group body
        children();
        // Reset temp-group data
        this.tempGroupPrefix = tempGroupPrefixBefore;
        this.tempGroupMiddleware = tempGroupMiddlewareBefore;
        this.tempGroupDomains = tempGroupDomainsBefore;
    }
}
exports.RouteFacade = RouteFacade;
exports.Route = new RouteFacade();
