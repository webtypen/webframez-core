import { controllerMiddleware } from "../Auth/decorators";
import { DataActivity } from "../DataActivity/DataActivity";
import { Config } from "../Config";
import { normalizeBasename } from "../routing";
import { IncomingMessage, ServerResponse } from "http";
import { Response } from "./Response";
import { bindRequestSignal, Request } from "./Request";
import { bindTimingRequest, finishRequestTiming, startHandlerTiming, startTiming, timingAttributes, withRequestTiming } from "../Hooks/RequestTiming";
import querystring from "querystring";
import url from "url";
import { ErrorHandler } from "../ErrorHandling/ErrorHandler";
import { WebframezHooks } from "../Hooks/WebframezHooks";

type RouteObject = {
    path: string;
    component?: any;
    controller?: any;
    method_name?: string;
    options: { [key: string]: any };
    params?: object;
};

type RouteStore = Record<string, RouteObject[]>;

type RouteGroup = {
    order: number;
    candidates: RouteObject[];
};

type RouteIndex = {
    prefixes: Map<string, RouteGroup[]>;
    nextOrder: number;
};

type RouteParameter = {
    name: string;
    defaultValue: string | null;
};

type MiddlewareRejectSignal = {
    __middlewareReject: true;
    reason?: any;
    statusCode?: number;
    body?: any;
};

type RouteDomainMatchResult = {
    matches: boolean;
    matchedDomain: string | null;
    wildcard: string | null;
};

function requestTelemetryAttributes(request?: Request | null) {
    if (!request || !request.url) {
        return {};
    }

    const target = request.url;
    const path = target.indexOf("?") >= 0 ? target.substring(0, target.indexOf("?")) : target;

    return {
        "url.path": path,
        "http.target": target,
        "webframez.request.path": path,
        ...timingAttributes(),
    };
}

class RouterFacade {
    /**
     * Basename
     */
    basename: string | null = null;

    /**
     * Kernel-Class
     */
    kernel: any | null = null;

    /**
     * Mode
     */
    mode: any | null = null;
    maxRequestBodySizeBytes: number | null = 10 * 1024 * 1024;

    private routeIndexes = new WeakMap<RouteStore, RouteIndex>();
    private routeStores = this.createRouteStores();
    private domainFilters = new WeakMap<RouteObject, { source: unknown[]; filters: string[] }>();
    private routePatternCache = new Map<string, { regex: RegExp; parameters: RouteParameter[] }>();
    private domainRegexCache = new Map<string, RegExp>();

    private createRouteStores() {
        const stores = new Map<string, RouteStore>();
        for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
            const routes: RouteStore = {};
            stores.set(method, routes);
            this.routeIndexes.set(routes, { prefixes: new Map(), nextOrder: 0 });
        }
        return stores;
    }

    private exposeRouteStore(method: string) {
        const routes = this.routeStores.get(method)!;
        // Legacy consumers may retain and mutate any nested route or array after reading it.
        // Fall back to live traversal for that method until the next init.
        this.routeIndexes.delete(routes);
        return routes;
    }

    get routesGET() {
        return this.exposeRouteStore("GET");
    }

    set routesGET(routes: RouteStore) {
        this.routeStores.set("GET", routes);
    }

    get routesHEAD() {
        return this.exposeRouteStore("HEAD");
    }

    set routesHEAD(routes: RouteStore) {
        this.routeStores.set("HEAD", routes);
    }

    get routesPOST() {
        return this.exposeRouteStore("POST");
    }

    set routesPOST(routes: RouteStore) {
        this.routeStores.set("POST", routes);
    }

    get routesPUT() {
        return this.exposeRouteStore("PUT");
    }

    set routesPUT(routes: RouteStore) {
        this.routeStores.set("PUT", routes);
    }

    get routesPATCH() {
        return this.exposeRouteStore("PATCH");
    }

    set routesPATCH(routes: RouteStore) {
        this.routeStores.set("PATCH", routes);
    }

    get routesDELETE() {
        return this.exposeRouteStore("DELETE");
    }

    set routesDELETE(routes: RouteStore) {
        this.routeStores.set("DELETE", routes);
    }

    /**
     * Load the application-routes
     */
    init(options?: any) {
        this.basename = normalizeBasename(options?.basename !== undefined
            ? options.basename : Config.get("application.router.basename"));
        (globalThis as { __WEBFRAMEZ_ROUTER_BASENAME__?: string }).__WEBFRAMEZ_ROUTER_BASENAME__ = this.basename;
        this.kernel = options && options.kernel ? options.kernel : null;
        this.mode = options && options.mode ? options.mode : null;
        this.maxRequestBodySizeBytes =
            options && options.maxRequestBodySizeBytes !== undefined
                ? options.maxRequestBodySizeBytes
                : 10 * 1024 * 1024;
        this.routeStores = this.createRouteStores();
        this.domainFilters = new WeakMap();
        this.routePatternCache.clear();
        this.domainRegexCache.clear();

        // Load routes
        if (options.routesFunction) {
            options.routesFunction();
        } else {
            require(process.cwd() + "/app/routes");
        }
    }

    /**
     * Dissolves 'MyController@myFunction'
     *
     * @param str
     */
    dissolveStringComponent(str: string, path: string) {
        const split = str.split("@");

        if (!split || !split[0] || split[0].trim() === "" || !split[1] || split[1].trim() === "") {
            throw new Error("Missing Controller Route for '" + path + "'");
        }

        const controller = this.kernel.controller[split[0]];
        if (!controller) {
            throw new Error("Could not dissvole Controller '" + split[0] + "' from route ' +  path+ '");
        }

        return {
            controller: controller,
            method_name: split[1],
        };
    }

    /**
     * Register a route
     *
     * @param type
     * @param path
     * @param component
     * @param options
     */
    register(type: string, path: string, component: any, options: object) {
        if (this.basename) {
            path = this.basename + path;
        }

        let routeConf: any = {
            path: path,
            options: options,
        };

        if (typeof component === "string") {
            const stringComponent = this.dissolveStringComponent(component, path);
            routeConf.controller = stringComponent.controller;
            routeConf.method_name = stringComponent.method_name;
            const middleware = controllerMiddleware(routeConf.controller, routeConf.method_name);
            if (middleware.length) routeConf.options = { ...options, middleware: [
                ...(routeConf.options?.middleware || []), ...middleware,
            ] };
        } else {
            routeConf.component = component;
        }

        this.getRoutePattern(path);
        for (const domain of this.cachedDomainFilters(routeConf)) {
            this.getDomainRegex(domain);
        }

        const routes = this.routeStores.get(type);
        if (!routes) return;

        if (!routes[path]) {
            const candidates: RouteObject[] = [];
            routes[path] = candidates;
            const index = this.routeIndexes.get(routes);
            if (index) this.indexRouteGroup(index, path, candidates);
        }
        routes[path].push(routeConf);
    }

    private indexRouteGroup(index: RouteIndex, path: string, candidates: RouteObject[]) {
        const token = path.search(/\/:\w|\/\*|\*/);
        if (token < 0) return; // Static paths are handled by the exact lookup.

        // For inline stars (/asset-*) only complete preceding segments are safe to index.
        const end = path[token] === "/" ? token : Math.max(0, path.lastIndexOf("/", token));
        const prefix = path.slice(0, end);
        let groups = index.prefixes.get(prefix);
        if (!groups) {
            groups = [];
            index.prefixes.set(prefix, groups);
        }
        groups.push({ order: index.nextOrder++, candidates });
    }

    private routeCandidates(routes: RouteStore, url: string) {
        const index = this.routeIndexes.get(routes);
        if (!index) return Object.values(routes);

        let groups = index.prefixes.get("");
        let merged = false;
        for (let start = 1; start <= url.length; ) {
            const slash = url.indexOf("/", start);
            const end = slash < 0 ? url.length : slash;
            const next = index.prefixes.get(url.slice(0, end));
            if (next) {
                if (groups) {
                    groups = groups.concat(next);
                    merged = true;
                } else {
                    groups = next;
                }
            }
            start = end + 1;
        }

        if (!groups) return [];
        // Merging broader and narrower prefixes must not change registration order.
        if (merged) groups.sort((left, right) => left.order - right.order);
        return groups.map((group) => group.candidates);
    }

    /**
     * Loads the matching route based on the request-url
     *
     * @param req
     * @returns
     */
    dissolve(req: Request): RouteObject | null {
        if (!req || !req.url) {
            return null;
        }

        const cleanUrl =
            req.url.indexOf("?") > 0
                ? req.url.substring(0, req.url.indexOf("?"))
                : req.url.indexOf("#") > 0
                ? req.url.substring(0, req.url.indexOf("#"))
                : req.url;

        const method = req.method === "OPTIONS" ? req.headers["access-control-request-method"] : req.method;
        const routes = this.routeStores.get(method);
        return routes ? this.dissolveRoute(routes, cleanUrl, req) : null;
    }

    /**
     * Extrahiert die Parameterwerte aus einer URL basierend auf einem Routenpfad.
     * @param {string} path - Der Routenpfad.
     * @param {Array} match - Das Match-Array des regulären Ausdrucks.
     * @returns {Object} - Ein Objekt mit den extrahierten Parametern.
     */
    extractParams(path: string, match: any) {
        const params: any = {};
        const { parameters } = this.getRoutePattern(path);
        for (let index = 0; index < parameters.length; index++) {
            const { name, defaultValue } = parameters[index];
            params[name] = match[index + 1] || defaultValue;
        }

        return params;
    }

    escapeRegexPart(value: string) {
        return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    buildRouteRegex(path: string, parameters?: RouteParameter[]) {
        const tokens = /\/:(\w+)(\?)?|\/?(\*{1,2})/g;
        let source = "^";
        let offset = 0;
        let token: RegExpExecArray | null;

        // Emit each capture and its parameter together, in path order.
        while ((token = tokens.exec(path))) {
            const [fragment, name, optional, stars] = token;
            source += this.escapeRegexPart(path.slice(offset, token.index));
            if (name) {
                parameters?.push({ name, defaultValue: null });
                source += optional ? "(?:/([^/]+))?" : "/([^/]+)";
            } else {
                parameters?.push({ name: stars === "**" ? "wildcard" : "splat", defaultValue: "" });
                source += fragment === "/*" ? "(?:/(.*))?" : fragment === "/**" ? "/(.*)" : "(.*)";
            }
            offset = tokens.lastIndex;
        }

        return new RegExp(source + this.escapeRegexPart(path.slice(offset)) + "$");
    }

    private getRoutePattern(path: string) {
        let pattern = this.routePatternCache.get(path);
        if (!pattern) {
            const parameters: RouteParameter[] = [];
            pattern = { regex: this.buildRouteRegex(path, parameters), parameters };
            this.routePatternCache.set(path, pattern);
        }
        return pattern;
    }

    private getDomainRegex(domain: string) {
        let regex = this.domainRegexCache.get(domain);
        if (!regex) {
            regex = this.buildDomainRegex(domain);
            this.domainRegexCache.set(domain, regex);
        }
        return regex;
    }

    normalizeDomainString(value: string) {
        if (!value || value.trim() === "") {
            return null;
        }

        let normalized = value.trim().toLowerCase();
        if (normalized.includes("://")) {
            normalized = normalized.split("://")[1];
        }

        if (normalized.includes("/")) {
            normalized = normalized.split("/")[0];
        }

        if (normalized.startsWith("[")) {
            const bracketEnd = normalized.indexOf("]");
            if (bracketEnd > 0) {
                normalized = normalized.substring(1, bracketEnd);
            }
        } else {
            normalized = normalized.replace(/:\d+$/, "");
        }

        normalized = normalized.replace(/\.$/, "");
        return normalized.trim() !== "" ? normalized : null;
    }

    getRequestHostCandidates(request?: Request) {
        if (!request || !request.headers) {
            return [];
        }

        const possibleHeaders = [
            request.headers["x-forwarded-host"],
            request.headers["x-original-host"],
            request.headers["host"],
        ];

        const values: string[] = [];
        for (const headerValue of possibleHeaders) {
            if (!headerValue) {
                continue;
            }

            if (Array.isArray(headerValue)) {
                for (const singleHeaderValue of headerValue) {
                    if (typeof singleHeaderValue === "string") {
                        values.push(...singleHeaderValue.split(","));
                    }
                }
            } else if (typeof headerValue === "string") {
                values.push(...headerValue.split(","));
            }
        }

        const normalizedValues = values
            .map((value) => this.normalizeDomainString(value))
            .filter((value): value is string => !!value);

        return [...new Set(normalizedValues)];
    }

    getRouteDomainFilters(routeObj: RouteObject) {
        if (!routeObj || !routeObj.options || !Array.isArray(routeObj.options.domains)) {
            return [];
        }

        const domains = routeObj.options.domains
            .filter((domain: any) => typeof domain === "string")
            .map((domain: string) => this.normalizeDomainString(domain))
            .filter((domain: string | null): domain is string => !!domain);

        return [...new Set(domains)];
    }

    private cachedDomainFilters(route: RouteObject) {
        const domains = route.options?.domains;
        if (!Array.isArray(domains) || !domains.length) return [];

        const cached = this.domainFilters.get(route);
        if (cached && domains.length === cached.source.length && cached.source.every((value, i) => value === domains[i])) {
            return cached.filters;
        }

        const filters = this.getRouteDomainFilters(route);
        this.domainFilters.set(route, { source: [...domains], filters });
        return filters;
    }

    buildDomainRegex(domainFilter: string) {
        const escapedSegments = domainFilter.split("*").map((segment) => this.escapeRegexPart(segment));
        const regexBody = escapedSegments.join("(.*)");
        return new RegExp("^" + regexBody + "$", "i");
    }

    matchDomainFilter(hostname: string, domainFilter: string): RouteDomainMatchResult {
        const regex = this.getDomainRegex(domainFilter);
        const match = hostname.match(regex);
        if (!match) {
            return { matches: false, matchedDomain: null, wildcard: null };
        }

        const wildcardValue = domainFilter.includes("*") && match.length > 1 ? match[1] || "" : null;
        return {
            matches: true,
            matchedDomain: hostname,
            wildcard: wildcardValue,
        };
    }

    resolveDomainMatch(routeObj: RouteObject, request?: Request, lookup: { hosts?: string[] } = {}): RouteDomainMatchResult {
        const domainFilters = this.cachedDomainFilters(routeObj);
        if (domainFilters.length < 1) {
            return { matches: true, matchedDomain: null, wildcard: null };
        }

        const hostCandidates = (lookup.hosts ??= this.getRequestHostCandidates(request));
        for (const hostCandidate of hostCandidates) {
            for (const domainFilter of domainFilters) {
                const match = this.matchDomainFilter(hostCandidate, domainFilter);
                if (match.matches) {
                    return match;
                }
            }
        }

        return { matches: false, matchedDomain: null, wildcard: null };
    }

    applyDomainMatchToRequest(request: Request, domainMatch: RouteDomainMatchResult) {
        request.routeDomainMatch = domainMatch.matchedDomain;
        request.routeDomainWildcard = domainMatch.wildcard;
    }

    createMiddlewareRejectSignal(reason?: any, body?: any): MiddlewareRejectSignal {
        return {
            __middlewareReject: true,
            reason: reason,
            ...(typeof reason === "number" && Number.isInteger(reason) && reason >= 400 && reason <= 599
                ? { statusCode: reason, body } : {}),
        };
    }

    isMiddlewareRejectSignal(error: any): error is MiddlewareRejectSignal {
        return !!(error && typeof error === "object" && error.__middlewareReject === true);
    }

    /**
     * Dissolves the matching route based on the request-url and an object of routes
     *
     * @param routes
     * @param url
     * @returns
     */
    dissolveRoute(routes: any, url: string, request?: Request) {
        const lookup = {};
        const exactRouteCandidates = routes[url];
        if (exactRouteCandidates && exactRouteCandidates.length > 0) {
            for (const routeObj of exactRouteCandidates) {
                const domainMatch = this.resolveDomainMatch(routeObj, request, lookup);
                if (!domainMatch.matches) {
                    continue;
                }

                if (request) {
                    request.params = {};
                    this.applyDomainMatchToRequest(request, domainMatch);
                }

                return { ...routeObj, params: {} };
            }
        }

        for (const routeCandidates of this.routeCandidates(routes, url)) {
            if (routeCandidates === exactRouteCandidates || !Array.isArray(routeCandidates)) {
                continue;
            }

            for (const routeObj of routeCandidates) {
                const match = url.match(this.getRoutePattern(routeObj.path).regex);
                if (!match) {
                    continue;
                }

                const domainMatch = this.resolveDomainMatch(routeObj, request, lookup);
                if (!domainMatch.matches) {
                    continue;
                }

                const extractedParams = this.extractParams(routeObj.path, match);
                if (request) {
                    request.params = extractedParams;
                    this.applyDomainMatchToRequest(request, domainMatch);
                }

                return { ...routeObj, params: extractedParams };
            }
        }
    }

    /**
     * Processes a request
     *
     * @param req
     * @param res
     */
    async handleRequest(req: null | IncomingMessage, res: null | ServerResponse, options?: any) {
        return ErrorHandler.withContext({ applicationType: this.mode === "aws-lambda" ? "LambdaApplication" : "WebApplication", scope: "controller", operationId: WebframezHooks.createOperationId("request") }, () => withRequestTiming(() => this.handleRequestScoped(req, res, options)));
    }

    private async handleRequestScoped(req: null | IncomingMessage, res: null | ServerResponse, options?: any) {
        const httpOperationId = WebframezHooks.createOperationId("http");
        const initialMethod =
            req && req.method
                ? req.method
                : this.mode === "aws-lambda" && options && options.event && options.event.requestContext && options.event.requestContext.http
                ? options.event.requestContext.http.method
                : null;
        if (WebframezHooks.hasListeners("http.request.start")) {
            const pending = WebframezHooks.dispatch("http.request.start", {
                operationId: httpOperationId,
                name: initialMethod || (this.mode === "aws-lambda" ? "lambda" : "request"),
                attributes: {
                    "http.request.method": initialMethod,
                    "webframez.mode": this.mode,
                },
            });
            if (pending) await pending;
        }

        let request: Request;

        try {
            request = await this.mapRequest(req, options);
        } catch (e: any) {
            const response = new Response({ mode: this.mode });
            if (res) {
                response.setServerResponse(res);
            }

            const fallbackRequest = new Request();
            if (req) {
                fallbackRequest.headers = req.headers;
                fallbackRequest.url = req.url ? req.url : "";
                fallbackRequest.method = req.method ? req.method : "";
            }

            const statusCode =
                e && typeof e === "object" && e.statusCode && !isNaN(parseInt(e.statusCode))
                    ? parseInt(e.statusCode)
                    : 500;

            await ErrorHandler.report(e, {
                scope: "controller",
                source: "router.mapRequest",
                controller: {
                    method: fallbackRequest.method,
                    url: fallbackRequest.url,
                },
            });

            const errorResult = this.handleError(fallbackRequest, response, statusCode, e);
            finishRequestTiming(true);
            if (WebframezHooks.hasListeners("http.request.error")) {
                const pending = WebframezHooks.dispatch("http.request.error", {
                    operationId: httpOperationId,
                    name: `${fallbackRequest.method || "HTTP"} unmatched`,
                    status: "error",
                    error: e,
                    request: fallbackRequest,
                    response,
                    attributes: {
                        "http.request.method": fallbackRequest.method || null,
                        "http.response.status_code": statusCode,
                        ...requestTelemetryAttributes(fallbackRequest),
                        "webframez.mode": this.mode,
                    },
                });
                if (pending) await pending;
            }
            return errorResult;
        }

        bindTimingRequest(request);
        if (res && typeof res.once === "function") bindRequestSignal(request, res);
        if (res?.destroyed) return;
        return DataActivity.withRequest(request, () => DataActivity.withContext({ requestId: httpOperationId },
            () => this.handleActivityRequest(request, res, httpOperationId)));
    }

    private async handleActivityRequest(request: Request, res: null | ServerResponse, httpOperationId: string) {
        let routeOperationId: string | null = null;
        const routeDone = startTiming("route");
        const route = this.dissolve(request);
        routeDone?.();
        const response = new Response({ mode: this.mode });
        if (res) {
            response.setServerResponse(res);
        }

        if (!route) {
            const notFoundResult = this.handleError(request, response, 404, "Not found '" + request.url + "' ...");
            finishRequestTiming(false);
            if (WebframezHooks.hasListeners("http.request.end")) {
                const pending = WebframezHooks.dispatch("http.request.end", {
                    operationId: httpOperationId,
                    name: `${request.method} unmatched`,
                    status: "ok",
                    request,
                    response,
                    attributes: {
                        "http.request.method": request.method,
                        "http.response.status_code": 404,
                        ...requestTelemetryAttributes(request),
                        "webframez.mode": this.mode,
                    },
                });
                if (pending) await pending;
            }
            return notFoundResult;
        }

        if (!(route.component && typeof route.component === "function") && !(route.controller && route.method_name)) {
            const missingRouteResult = this.handleError(request, response, 404, "Missing route function ...");
            finishRequestTiming(false);
            if (WebframezHooks.hasListeners("http.request.end")) {
                const pending = WebframezHooks.dispatch("http.request.end", {
                    operationId: httpOperationId,
                    name: `${request.method} ${route.path}`,
                    status: "ok",
                    request,
                    response,
                    attributes: {
                        "http.request.method": request.method,
                        "http.response.status_code": 404,
                        "url.template": route.path,
                        "webframez.route": route.path,
                        ...requestTelemetryAttributes(request),
                        "webframez.mode": this.mode,
                    },
                });
                if (pending) await pending;
            }
            return missingRouteResult;
        }

        try {
            const middlewareDone = startTiming("middleware");
            try {
                await this.handleMiddleware(route, request, response);
            } finally {
                middlewareDone?.();
            }
            if (res?.destroyed && !res.writableFinished) return;

            if (request.method === "OPTIONS" && !request.skipOptionsForward) {
                const optionsResult = this.handleReturn(request, response, "");
                finishRequestTiming(response.statusCode >= 500);
                if (WebframezHooks.hasListeners("http.request.end")) {
                    const pending = WebframezHooks.dispatch("http.request.end", {
                        operationId: httpOperationId,
                        name: `${request.method} ${route.path}`,
                        status: "ok",
                        request,
                        response,
                        attributes: {
                            "http.request.method": request.method,
                            "http.response.status_code": response.statusCode || 200,
                            "url.template": route.path,
                            "webframez.route": route.path,
                            ...requestTelemetryAttributes(request),
                            "webframez.mode": this.mode,
                        },
                    });
                    if (pending) await pending;
                }
                return optionsResult;
            }

            let result = null;
            routeOperationId = WebframezHooks.createOperationId("route");
            const handlerKey = route.controller && route.method_name
                ? `${route.controller.name || "Controller"}@${route.method_name}`
                : "component";
            startHandlerTiming(handlerKey);
            if (WebframezHooks.hasListeners("route.handler.start")) {
                const pending = WebframezHooks.dispatch("route.handler.start", {
                    operationId: routeOperationId,
                    parentOperationId: httpOperationId,
                    name: `${request.method} ${route.path}`,
                    attributes: {
                        "http.request.method": request.method,
                        "url.template": route.path,
                        "webframez.route": route.path,
                        "webframez.route.handler": handlerKey,
                    },
                });
                if (pending) await pending;
            }

            if (route.controller && route.method_name) {
                const controllerInstance = new route.controller();

                if (!controllerInstance[route.method_name]) {
                    const unknownMethodResult = this.handleError(request, response, 404, "Unknown method '" + route.method_name + "'.");
                    finishRequestTiming(false, true);
                    if (WebframezHooks.hasListeners("route.handler.error")) {
                        const pending = WebframezHooks.dispatch("route.handler.error", {
                            operationId: routeOperationId,
                            parentOperationId: httpOperationId,
                            name: `${request.method} ${route.path}`,
                            status: "error",
                            error: new Error("Unknown route method"),
                            attributes: {
                                "http.request.method": request.method,
                                "http.response.status_code": 404,
                                "url.template": route.path,
                                "webframez.route": route.path,
                                "webframez.route.handler": `${route.controller.name || "Controller"}@${route.method_name}`,
                            },
                        });
                        if (pending) await pending;
                    }
                    if (WebframezHooks.hasListeners("http.request.end")) {
                        const pending = WebframezHooks.dispatch("http.request.end", {
                            operationId: httpOperationId,
                            name: `${request.method} ${route.path}`,
                            status: "ok",
                            request,
                            response,
                            attributes: {
                                "http.request.method": request.method,
                                "http.response.status_code": 404,
                                "url.template": route.path,
                                "webframez.route": route.path,
                                ...requestTelemetryAttributes(request),
                                "webframez.mode": this.mode,
                            },
                        });
                        if (pending) await pending;
                    }
                    return unknownMethodResult;
                }

                result = await DataActivity.withContext({ source: { type: "http", name: route.path } },
                    () => controllerInstance[route.method_name!].bind(controllerInstance)(request, response));
            } else {
                result = await DataActivity.withContext({ source: { type: "http", name: route.path } },
                    () => route.component(request, response));
            }
            const returnResult = this.handleReturn(request, response, result);
            finishRequestTiming(response.statusCode >= 500);
            if (WebframezHooks.hasListeners("route.handler.end")) {
                const pending = WebframezHooks.dispatch("route.handler.end", {
                    operationId: routeOperationId,
                    parentOperationId: httpOperationId,
                    name: `${request.method} ${route.path}`,
                    status: "ok",
                    attributes: {
                        "http.request.method": request.method,
                        "http.response.status_code": response.statusCode || 200,
                        "url.template": route.path,
                        "webframez.route": route.path,
                    },
                });
                if (pending) await pending;
            }
            if (WebframezHooks.hasListeners("http.request.end")) {
                const pending = WebframezHooks.dispatch("http.request.end", {
                    operationId: httpOperationId,
                    name: `${request.method} ${route.path}`,
                    status: "ok",
                    request,
                    response,
                    attributes: {
                        "http.request.method": request.method,
                        "http.response.status_code": response.statusCode || 200,
                        "url.template": route.path,
                        "webframez.route": route.path,
                        ...requestTelemetryAttributes(request),
                        "webframez.mode": this.mode,
                    },
                });
                if (pending) await pending;
            }
            return returnResult;
        } catch (e: any) {
            if (this.isMiddlewareRejectSignal(e)) {
                // Preserve the explicit reject(status, body) API used by existing consumers.
                // A regular reject(reason) continues through the standard error handler.
                let middlewareErrorResult: any;
                if (e.statusCode && e.body !== undefined) {
                    if (typeof e.body === "object" && e.body !== null && !Buffer.isBuffer(e.body)) {
                        response.header("content-type", "application/json");
                    }
                    response.status(e.statusCode).send(e.body);
                    middlewareErrorResult = this.handleReturn(request, response, e.body);
                } else {
                    middlewareErrorResult = this.handleError(request, response,
                        e.statusCode ?? (response.statusCode >= 400 ? response.statusCode : ErrorHandler.httpStatus(e.reason)), e.reason);
                }
                finishRequestTiming(true);
                if (WebframezHooks.hasListeners("http.request.error")) {
                    const pending = WebframezHooks.dispatch("http.request.error", {
                        operationId: httpOperationId,
                        name: `${request.method} ${route.path}`,
                        status: "error",
                        error: e.reason || e,
                        request,
                        response,
                        attributes: {
                            "http.request.method": request.method,
                            "http.response.status_code": response.statusCode,
                            "url.template": route.path,
                            "webframez.route": route.path,
                            ...requestTelemetryAttributes(request),
                            "webframez.mode": this.mode,
                        },
                    });
                    if (pending) await pending;
                }
                return middlewareErrorResult;
            }

            await ErrorHandler.report(e, {
                scope: "controller",
                source: "router.handleRequest",
                controller: {
                    routePath: route.path,
                    method: request.method,
                    url: request.url,
                },
                metadata: {
                    params: request.params,
                    query: request.query,
                },
            });
            const errorResult = this.handleError(request, response, ErrorHandler.httpStatus(e), e);
            finishRequestTiming(true);
            if (routeOperationId) {
                if (WebframezHooks.hasListeners("route.handler.error")) {
                    const pending = WebframezHooks.dispatch("route.handler.error", {
                        operationId: routeOperationId,
                        parentOperationId: httpOperationId,
                        name: `${request.method} ${route.path}`,
                        status: "error",
                        error: e,
                        attributes: {
                            "http.request.method": request.method,
                            "http.response.status_code": response.statusCode,
                            "url.template": route.path,
                            "webframez.route": route.path,
                        },
                    });
                    if (pending) await pending;
                }
            }
            if (WebframezHooks.hasListeners("http.request.error")) {
                const pending = WebframezHooks.dispatch("http.request.error", {
                    operationId: httpOperationId,
                    name: `${request.method} ${route.path}`,
                    status: "error",
                    error: e,
                    request,
                    response,
                    attributes: {
                        "http.request.method": request.method,
                        "http.response.status_code": response.statusCode,
                        "url.template": route.path,
                        "webframez.route": route.path,
                        ...requestTelemetryAttributes(request),
                        "webframez.mode": this.mode,
                    },
                });
                if (pending) await pending;
            }
            return errorResult;
        }
    }

    async handleMiddleware(route: RouteObject, request: Request, response: Response) {
        if (!route || !route.options || !route.options.middleware || route.options.middleware.length < 1) {
            return;
        }

        for (let middlewareKey of route.options.middleware) {
            const middleware = typeof middlewareKey === "function" ? middlewareKey : this.kernel.middleware[middlewareKey];
            if (!middleware) {
                throw new Error("Unknown middleware `" + middlewareKey + "` ...");
            }

            await new Promise((resolve, reject) => {
                try {
                    Promise.resolve(middleware(
                        resolve,
                        (reason?: any, body?: any) => reject(this.createMiddlewareRejectSignal(reason, body)),
                        request,
                        response
                    )).catch(reject);
                } catch (e) {
                    reject(e);
                }
            });
        }
    }

    /**
     * Runs registered kernel middleware outside a regular route definition.
     * Package-provided multiplexing endpoints can use this while preserving
     * the router's existing next/reject behavior.
     */
    async runMiddleware(middlewareKeys: string[], request: Request, response: Response) {
        const middleware = Array.from(
            new Set(
                (middlewareKeys || []).filter(
                    (key): key is string =>
                        typeof key === "string" && key.trim() !== "",
                ),
            ),
        );

        await this.handleMiddleware(
            {
                path: request.pathname || request.url || "",
                options: { middleware },
            },
            request,
            response,
        );
    }

    async mapRequest(req: null | IncomingMessage, options?: any) {
        const request = new Request();
        if (!req && this.mode === "aws-lambda" && options && options.event) {
            request.method = options.event.requestContext.http.method;
            request.url =
                options.event.rawPath +
                (options.event.rawQueryString && options.event.rawQueryString.trim() !== "" ? "?" + options.event.rawQueryString : "");
            request.headers = options.event.headers;
            request.query = options.event.queryStringParameters ? options.event.queryStringParameters : {};
            request.bodyPlain = options && options.event && options.event.body ? options.event.body : "";
        } else if (req && req instanceof IncomingMessage) {
            const parsedUrl = req.url ? url.parse(req.url) : null;
            const searchParams = parsedUrl && parsedUrl.query ? new URLSearchParams(parsedUrl.query) : null;
            const queryParams = searchParams ? Object.fromEntries(searchParams.entries()) : {};

            request.message = req;
            request.headers = req.headers;
            request.rawHeaders = req.rawHeaders;
            request.url = req.url ? req.url : "";
            request.method = req.method ? req.method : "";
            request.socket = req.socket;
            request.query = queryParams;
            request.queryRaw = parsedUrl && parsedUrl.query ? parsedUrl.query : "";
            request.pathname = parsedUrl ? parsedUrl.pathname : "";

            const shouldParseBody = ["POST", "PUT", "PATCH", "DELETE"].includes(request.method.toUpperCase());
            if (shouldParseBody) {
                const parsedBody: any = await this.parseRequestBody(req);
                request.bodyPlain = parsedBody ? parsedBody.plain : "";
                request.body = parsedBody ? parsedBody.parsed : {};
            } else {
                request.bodyPlain = "";
                request.body = {};
            }
        }
        return request;
    }

    async parseRequestBody(req: IncomingMessage) {
        return new Promise((resolve, reject) => {
            let settled = false;
            const safeResolve = (value: any) => {
                if (settled) return;
                settled = true;
                resolve(value);
            };
            const safeReject = (error: any) => {
                if (settled) return;
                settled = true;
                reject(error);
            };

            const contentType = req.headers["content-type"] || "";
            if (contentType.includes("multipart/form-data")) {
                safeResolve({ plain: {}, parsed: {} });
                return;
            }

            const chunks: Buffer[] = [];
            let bodyLength = 0;
            const maxBodySize = this.maxRequestBodySizeBytes;

            req.on("data", (chunk: any) => {
                // Keep draining the socket after rejection without buffering any further bytes.
                if (settled) return;
                const chunkBuffer: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                bodyLength += chunkBuffer.length;

                if (maxBodySize !== null && maxBodySize !== undefined && maxBodySize >= 0 && bodyLength > maxBodySize) {
                    chunks.length = 0;
                    const error: any = new Error("Payload too large");
                    error.statusCode = 413;
                    safeReject(error);
                    return;
                }

                chunks.push(chunkBuffer);
            });

            req.on("end", () => {
                if (settled) return;
                const body = Buffer.concat(chunks as Uint8Array[]);
                chunks.length = 0;

                // Content-Type Verarbeitung
                if (contentType.includes("application/json")) {
                    try {
                        const text = body.toString();
                        safeResolve({ plain: body, parsed: text && text.trim() !== "" ? JSON.parse(text) : {} });
                    } catch (e) {
                        const error: any = new Error("Invalid JSON");
                        error.statusCode = 400;
                        safeReject(error);
                    }
                } else if (contentType.includes("application/x-www-form-urlencoded")) {
                    safeResolve({ plain: body, parsed: querystring.parse(body.toString()) });
                } else {
                    safeResolve({ plain: body, parsed: body.toString() });
                }
            });

            req.on("error", (err) => {
                safeReject(err);
            });
        });
    }

    handleReturn(request: Request, response: Response, body: any) {
        if (response.res && response.res instanceof ServerResponse) {
            if (!response.res.writableEnded) response.end();
            return;
        }

        // Lambda uses the payload passed to send(), including when the handler returns the fluent Response.
        const content = response.content !== undefined || body === response ? response.content : body;
        const { statusCode, headers } = response;
        if (request.method === "HEAD" || statusCode === 204 || statusCode === 304 || content === undefined) {
            return { statusCode, headers, body: "" };
        }
        if (Buffer.isBuffer(content)) {
            return { statusCode, headers, body: content.toString("base64"), isBase64Encoded: true };
        }
        if (typeof content === "string") {
            return { statusCode, headers, body: content };
        }

        if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
            response.header("content-type", "application/json");
        }
        return { statusCode, headers, body: JSON.stringify(content) };
    }

    handleError(request: Request, response: Response, statusCode: number, error: Error | string) {
        if (error) {
            console.error(error);
        }

        if (response.res && response.res instanceof ServerResponse && response.res.writableEnded) {
            return;
        }

        const errorMessage = ErrorHandler.publicMessage(error, statusCode);

        let data: any = "";
        const typeHeader = Object.keys(response.headers).find((key) => key.toLowerCase() === "content-type") || "Content-Type";
        const contentType = response.headers[typeHeader] || request.headers["content-type"] || "";
        if (contentType.includes("application/json")) {
            response.header(typeHeader, "application/json");

            data = {
                status: "error",
                message: errorMessage,
            };
        } else {
            response.header(typeHeader, "text/html");

            data = "<div>" + errorMessage.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;") + "</div>";
        }

        response.status(statusCode).send(data);
        return this.handleReturn(request, response, data);
    }
}

export const Router = new RouterFacade();
