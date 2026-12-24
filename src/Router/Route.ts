import { appPath, appRelativePath } from "../routing";
import { Router } from "./Router";
import { dataBuilderRoute, DataBuilderRouteOptions } from "../DataBuilder/DataBuilderRoute";
import { AuthRouteOptions } from "../Auth/ModelAuth";
import { Auth, authRoute } from "../Auth/Auth";

type RouteRegistrationOptions = { [key: string]: any };

type RouteRegistrationHandler = (
    method: string,
    path: string,
    component: any,
    options?: RouteRegistrationOptions
) => void;

type RouteExtensionFactory = (route: RouteFacade) => (...args: any[]) => any;

export class RouteFacade {
    get basename(): string { return Router.basename || ""; }

    /** Public application URL, including the configured router basename. */
    path(value: string): string { return appPath(value, this.basename); }

    relativePath(value: string): string { return appRelativePath(value, this.basename); }

    tempGroupPrefix: string | null = null;
    tempGroupMiddleware: string[] | null = null;
    tempGroupDomains: string[] | null = null;

    private normalizeStringArray(values: any): string[] {
        if (!Array.isArray(values)) {
            return [];
        }

        return values
            .filter((value) => typeof value === "string" && value.trim() !== "")
            .map((value) => value.trim());
    }

    private registerWithGroupContext: RouteRegistrationHandler = (method, path, component, options) => {
        const mergedOptions: RouteRegistrationOptions = {
            ...(options ? options : {}),
        };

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

        Router.register(
            method,
            (this.tempGroupPrefix ? this.tempGroupPrefix : "") + path,
            component,
            mergedOptions
        );
    };

    /**
     * Register a custom route-method on the Route facade.
     * Allows optional packages to add framework-specific route helpers.
     */
    extend(name: string, factory: RouteExtensionFactory) {
        if (!name || name.trim() === "") {
            throw new Error("Route.extend requires a non-empty method name");
        }

        if (name in this && typeof (this as any)[name] === "function") {
            throw new Error("Route method '" + name + "' already exists");
        }

        if (!factory || typeof factory !== "function") {
            throw new Error("Route.extend requires a factory function");
        }

        (this as any)[name] = factory(this);
        return this;
    }

    /**
     * Register a GET-Method
     *
     * @param path
     * @param component
     * @param options
     */
    get(path: string, component: any, options?: RouteRegistrationOptions) {
        this.registerWithGroupContext("GET", path, component, options);
    }

    /** Register a HEAD route, for metadata without a response body. */
    head(path: string, component: any, options?: RouteRegistrationOptions) {
        this.registerWithGroupContext("HEAD", path, component, options);
    }

    /** Register the existing DataBuilder POST protocol with request-local configuration. */
    databuilder(path: string, options: DataBuilderRouteOptions = {}) {
        this.registerWithGroupContext("POST", path, dataBuilderRoute(options), { middleware: options.middleware, domains: options.domains });
    }

    /** Register CSRF, model login, logout and refresh using the browser auth contract. */
    auth(prefix: string, options: AuthRouteOptions = {}) {
        const { guard, auth = Auth.guardKey(guard), loginPath, loginResponse, middleware, domains, ...overrides } = options;
        if (guard && options.auth && auth !== Auth.guardKey(guard)) throw new Error("Conflicting route guards.");
        if (guard) Auth.scope(auth);
        if (typeof auth !== "string" || !/^[A-Za-z0-9_-]+$/.test(auth)) throw new Error("Route.auth expects an auth scope key.");
        if (Object.keys(overrides).length) {
            Auth.registerScope(auth, overrides);
        }
        const base = prefix.replace(/\/+$/, "");
        Auth.scope(auth).configureRoutes(base, loginPath);
        const registration = { middleware: options.middleware, domains: options.domains };
        this.get(`${base}/csrf`, authRoute("csrf", options), registration);
        this.post(options.loginPath || `${base}/login`, authRoute("login", options), registration);
        this.post(`${base}/logout`, authRoute("logout", options), registration);
        this.post(`${base}/refresh`, authRoute("refresh", options), registration);
    }

    /**
     * Register a POST-Method
     *
     * @param path
     * @param component
     * @param options
     */
    post(path: string, component: any, options?: RouteRegistrationOptions) {
        this.registerWithGroupContext("POST", path, component, options);
    }

    /**
     * Register a PUT-Method
     *
     * @param path
     * @param component
     * @param options
     */
    put(path: string, component: any, options?: RouteRegistrationOptions) {
        this.registerWithGroupContext("PUT", path, component, options);
    }

    /**
     * Register a PATCH-Method
     *
     * @param path
     * @param component
     * @param options
     */
    patch(path: string, component: any, options?: RouteRegistrationOptions) {
        this.registerWithGroupContext("PATCH", path, component, options);
    }

    /**
     * Register a DELETE-Method
     *
     * @param path
     * @param component
     * @param options
     */
    delete(path: string, component: any, options?: RouteRegistrationOptions) {
        this.registerWithGroupContext("DELETE", path, component, options);
    }

    group(config: { [key: string]: any }, children: any) {
        // Handle group prefix
        const tempGroupPrefixBefore = this.tempGroupPrefix ? this.tempGroupPrefix + "" : null;
        const tempGroupMiddlewareBefore =
            this.tempGroupMiddleware && this.tempGroupMiddleware.length > 0 ? [...this.tempGroupMiddleware] : null;
        const tempGroupDomainsBefore = this.tempGroupDomains && this.tempGroupDomains.length > 0 ? [...this.tempGroupDomains] : null;
        if (config && config.prefix && config.prefix.trim() !== "") {
            this.tempGroupPrefix = (this.tempGroupPrefix ? this.tempGroupPrefix : "") + config.prefix;
        }

        // Handle group middleware
        const groupMiddleware = this.normalizeStringArray(config && config.middleware ? config.middleware : []);
        if (groupMiddleware.length > 0) {
            if (!this.tempGroupMiddleware || this.tempGroupMiddleware.length === 0) {
                this.tempGroupMiddleware = [...groupMiddleware];
            } else {
                this.tempGroupMiddleware = [...new Set([...this.tempGroupMiddleware, ...groupMiddleware])];
            }
        }

        // Handle group domains
        const groupDomains = this.normalizeStringArray(config && config.domains ? config.domains : []);
        if (groupDomains.length > 0) {
            if (!this.tempGroupDomains || this.tempGroupDomains.length === 0) {
                this.tempGroupDomains = [...groupDomains];
            } else {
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

export const Route = new RouteFacade();
