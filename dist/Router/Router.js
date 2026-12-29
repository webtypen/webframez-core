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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Router = void 0;
const decorators_1 = require("../Auth/decorators");
const DataActivity_1 = require("../DataActivity/DataActivity");
const Config_1 = require("../Config");
const routing_1 = require("../routing");
const http_1 = require("http");
const Response_1 = require("./Response");
const Request_1 = require("./Request");
const RequestTiming_1 = require("../Hooks/RequestTiming");
const querystring_1 = __importDefault(require("querystring"));
const url_1 = __importDefault(require("url"));
const ErrorHandler_1 = require("../ErrorHandling/ErrorHandler");
const WebframezHooks_1 = require("../Hooks/WebframezHooks");
function requestTelemetryAttributes(request) {
    if (!request || !request.url) {
        return {};
    }
    const target = request.url;
    const path = target.indexOf("?") >= 0 ? target.substring(0, target.indexOf("?")) : target;
    return Object.assign({ "url.path": path, "http.target": target, "webframez.request.path": path }, (0, RequestTiming_1.timingAttributes)());
}
class RouterFacade {
    constructor() {
        /**
         * Basename
         */
        this.basename = null;
        /**
         * Kernel-Class
         */
        this.kernel = null;
        /**
         * Mode
         */
        this.mode = null;
        this.maxRequestBodySizeBytes = 10 * 1024 * 1024;
        this.routeIndexes = new WeakMap();
        this.routeStores = this.createRouteStores();
        this.domainFilters = new WeakMap();
        this.routePatternCache = new Map();
        this.domainRegexCache = new Map();
    }
    createRouteStores() {
        const stores = new Map();
        for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
            const routes = {};
            stores.set(method, routes);
            this.routeIndexes.set(routes, { prefixes: new Map(), nextOrder: 0 });
        }
        return stores;
    }
    exposeRouteStore(method) {
        const routes = this.routeStores.get(method);
        // Legacy consumers may retain and mutate any nested route or array after reading it.
        // Fall back to live traversal for that method until the next init.
        this.routeIndexes.delete(routes);
        return routes;
    }
    get routesGET() {
        return this.exposeRouteStore("GET");
    }
    set routesGET(routes) {
        this.routeStores.set("GET", routes);
    }
    get routesHEAD() {
        return this.exposeRouteStore("HEAD");
    }
    set routesHEAD(routes) {
        this.routeStores.set("HEAD", routes);
    }
    get routesPOST() {
        return this.exposeRouteStore("POST");
    }
    set routesPOST(routes) {
        this.routeStores.set("POST", routes);
    }
    get routesPUT() {
        return this.exposeRouteStore("PUT");
    }
    set routesPUT(routes) {
        this.routeStores.set("PUT", routes);
    }
    get routesPATCH() {
        return this.exposeRouteStore("PATCH");
    }
    set routesPATCH(routes) {
        this.routeStores.set("PATCH", routes);
    }
    get routesDELETE() {
        return this.exposeRouteStore("DELETE");
    }
    set routesDELETE(routes) {
        this.routeStores.set("DELETE", routes);
    }
    /**
     * Load the application-routes
     */
    init(options) {
        this.basename = (0, routing_1.normalizeBasename)((options === null || options === void 0 ? void 0 : options.basename) !== undefined
            ? options.basename : Config_1.Config.get("application.router.basename"));
        globalThis.__WEBFRAMEZ_ROUTER_BASENAME__ = this.basename;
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
        }
        else {
            require(process.cwd() + "/app/routes");
        }
    }
    /**
     * Dissolves 'MyController@myFunction'
     *
     * @param str
     */
    dissolveStringComponent(str, path) {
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
    register(type, path, component, options) {
        var _a;
        if (this.basename) {
            path = this.basename + path;
        }
        let routeConf = {
            path: path,
            options: options,
        };
        if (typeof component === "string") {
            const stringComponent = this.dissolveStringComponent(component, path);
            routeConf.controller = stringComponent.controller;
            routeConf.method_name = stringComponent.method_name;
            const middleware = (0, decorators_1.controllerMiddleware)(routeConf.controller, routeConf.method_name);
            if (middleware.length)
                routeConf.options = Object.assign(Object.assign({}, options), { middleware: [
                        ...(((_a = routeConf.options) === null || _a === void 0 ? void 0 : _a.middleware) || []), ...middleware,
                    ] });
        }
        else {
            routeConf.component = component;
        }
        this.getRoutePattern(path);
        for (const domain of this.cachedDomainFilters(routeConf)) {
            this.getDomainRegex(domain);
        }
        const routes = this.routeStores.get(type);
        if (!routes)
            return;
        if (!routes[path]) {
            const candidates = [];
            routes[path] = candidates;
            const index = this.routeIndexes.get(routes);
            if (index)
                this.indexRouteGroup(index, path, candidates);
        }
        routes[path].push(routeConf);
    }
    indexRouteGroup(index, path, candidates) {
        const token = path.search(/\/:\w|\/\*|\*/);
        if (token < 0)
            return; // Static paths are handled by the exact lookup.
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
    routeCandidates(routes, url) {
        const index = this.routeIndexes.get(routes);
        if (!index)
            return Object.values(routes);
        let groups = index.prefixes.get("");
        let merged = false;
        for (let start = 1; start <= url.length;) {
            const slash = url.indexOf("/", start);
            const end = slash < 0 ? url.length : slash;
            const next = index.prefixes.get(url.slice(0, end));
            if (next) {
                if (groups) {
                    groups = groups.concat(next);
                    merged = true;
                }
                else {
                    groups = next;
                }
            }
            start = end + 1;
        }
        if (!groups)
            return [];
        // Merging broader and narrower prefixes must not change registration order.
        if (merged)
            groups.sort((left, right) => left.order - right.order);
        return groups.map((group) => group.candidates);
    }
    /**
     * Loads the matching route based on the request-url
     *
     * @param req
     * @returns
     */
    dissolve(req) {
        if (!req || !req.url) {
            return null;
        }
        const cleanUrl = req.url.indexOf("?") > 0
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
    extractParams(path, match) {
        const params = {};
        const { parameters } = this.getRoutePattern(path);
        for (let index = 0; index < parameters.length; index++) {
            const { name, defaultValue } = parameters[index];
            params[name] = match[index + 1] || defaultValue;
        }
        return params;
    }
    escapeRegexPart(value) {
        return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    buildRouteRegex(path, parameters) {
        const tokens = /\/:(\w+)(\?)?|\/?(\*{1,2})/g;
        let source = "^";
        let offset = 0;
        let token;
        // Emit each capture and its parameter together, in path order.
        while ((token = tokens.exec(path))) {
            const [fragment, name, optional, stars] = token;
            source += this.escapeRegexPart(path.slice(offset, token.index));
            if (name) {
                parameters === null || parameters === void 0 ? void 0 : parameters.push({ name, defaultValue: null });
                source += optional ? "(?:/([^/]+))?" : "/([^/]+)";
            }
            else {
                parameters === null || parameters === void 0 ? void 0 : parameters.push({ name: stars === "**" ? "wildcard" : "splat", defaultValue: "" });
                source += fragment === "/*" ? "(?:/(.*))?" : fragment === "/**" ? "/(.*)" : "(.*)";
            }
            offset = tokens.lastIndex;
        }
        return new RegExp(source + this.escapeRegexPart(path.slice(offset)) + "$");
    }
    getRoutePattern(path) {
        let pattern = this.routePatternCache.get(path);
        if (!pattern) {
            const parameters = [];
            pattern = { regex: this.buildRouteRegex(path, parameters), parameters };
            this.routePatternCache.set(path, pattern);
        }
        return pattern;
    }
    getDomainRegex(domain) {
        let regex = this.domainRegexCache.get(domain);
        if (!regex) {
            regex = this.buildDomainRegex(domain);
            this.domainRegexCache.set(domain, regex);
        }
        return regex;
    }
    normalizeDomainString(value) {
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
        }
        else {
            normalized = normalized.replace(/:\d+$/, "");
        }
        normalized = normalized.replace(/\.$/, "");
        return normalized.trim() !== "" ? normalized : null;
    }
    getRequestHostCandidates(request) {
        if (!request || !request.headers) {
            return [];
        }
        const possibleHeaders = [
            request.headers["x-forwarded-host"],
            request.headers["x-original-host"],
            request.headers["host"],
        ];
        const values = [];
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
            }
            else if (typeof headerValue === "string") {
                values.push(...headerValue.split(","));
            }
        }
        const normalizedValues = values
            .map((value) => this.normalizeDomainString(value))
            .filter((value) => !!value);
        return [...new Set(normalizedValues)];
    }
    getRouteDomainFilters(routeObj) {
        if (!routeObj || !routeObj.options || !Array.isArray(routeObj.options.domains)) {
            return [];
        }
        const domains = routeObj.options.domains
            .filter((domain) => typeof domain === "string")
            .map((domain) => this.normalizeDomainString(domain))
            .filter((domain) => !!domain);
        return [...new Set(domains)];
    }
    cachedDomainFilters(route) {
        var _a;
        const domains = (_a = route.options) === null || _a === void 0 ? void 0 : _a.domains;
        if (!Array.isArray(domains) || !domains.length)
            return [];
        const cached = this.domainFilters.get(route);
        if (cached && domains.length === cached.source.length && cached.source.every((value, i) => value === domains[i])) {
            return cached.filters;
        }
        const filters = this.getRouteDomainFilters(route);
        this.domainFilters.set(route, { source: [...domains], filters });
        return filters;
    }
    buildDomainRegex(domainFilter) {
        const escapedSegments = domainFilter.split("*").map((segment) => this.escapeRegexPart(segment));
        const regexBody = escapedSegments.join("(.*)");
        return new RegExp("^" + regexBody + "$", "i");
    }
    matchDomainFilter(hostname, domainFilter) {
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
    resolveDomainMatch(routeObj, request, lookup = {}) {
        var _a;
        const domainFilters = this.cachedDomainFilters(routeObj);
        if (domainFilters.length < 1) {
            return { matches: true, matchedDomain: null, wildcard: null };
        }
        const hostCandidates = ((_a = lookup.hosts) !== null && _a !== void 0 ? _a : (lookup.hosts = this.getRequestHostCandidates(request)));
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
    applyDomainMatchToRequest(request, domainMatch) {
        request.routeDomainMatch = domainMatch.matchedDomain;
        request.routeDomainWildcard = domainMatch.wildcard;
    }
    createMiddlewareRejectSignal(reason, body) {
        return Object.assign({ __middlewareReject: true, reason: reason }, (typeof reason === "number" && Number.isInteger(reason) && reason >= 400 && reason <= 599
            ? { statusCode: reason, body } : {}));
    }
    isMiddlewareRejectSignal(error) {
        return !!(error && typeof error === "object" && error.__middlewareReject === true);
    }
    /**
     * Dissolves the matching route based on the request-url and an object of routes
     *
     * @param routes
     * @param url
     * @returns
     */
    dissolveRoute(routes, url, request) {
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
                return Object.assign(Object.assign({}, routeObj), { params: {} });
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
                return Object.assign(Object.assign({}, routeObj), { params: extractedParams });
            }
        }
    }
    /**
     * Processes a request
     *
     * @param req
     * @param res
     */
    handleRequest(req, res, options) {
        return __awaiter(this, void 0, void 0, function* () {
            return ErrorHandler_1.ErrorHandler.withContext({ applicationType: this.mode === "aws-lambda" ? "LambdaApplication" : "WebApplication", scope: "controller", operationId: WebframezHooks_1.WebframezHooks.createOperationId("request") }, () => (0, RequestTiming_1.withRequestTiming)(() => this.handleRequestScoped(req, res, options)));
        });
    }
    handleRequestScoped(req, res, options) {
        return __awaiter(this, void 0, void 0, function* () {
            const httpOperationId = WebframezHooks_1.WebframezHooks.createOperationId("http");
            const initialMethod = req && req.method
                ? req.method
                : this.mode === "aws-lambda" && options && options.event && options.event.requestContext && options.event.requestContext.http
                    ? options.event.requestContext.http.method
                    : null;
            if (WebframezHooks_1.WebframezHooks.hasListeners("http.request.start")) {
                const pending = WebframezHooks_1.WebframezHooks.dispatch("http.request.start", {
                    operationId: httpOperationId,
                    name: initialMethod || (this.mode === "aws-lambda" ? "lambda" : "request"),
                    attributes: {
                        "http.request.method": initialMethod,
                        "webframez.mode": this.mode,
                    },
                });
                if (pending)
                    yield pending;
            }
            let request;
            try {
                request = yield this.mapRequest(req, options);
            }
            catch (e) {
                const response = new Response_1.Response({ mode: this.mode });
                if (res) {
                    response.setServerResponse(res);
                }
                const fallbackRequest = new Request_1.Request();
                if (req) {
                    fallbackRequest.headers = req.headers;
                    fallbackRequest.url = req.url ? req.url : "";
                    fallbackRequest.method = req.method ? req.method : "";
                }
                const statusCode = e && typeof e === "object" && e.statusCode && !isNaN(parseInt(e.statusCode))
                    ? parseInt(e.statusCode)
                    : 500;
                yield ErrorHandler_1.ErrorHandler.report(e, {
                    scope: "controller",
                    source: "router.mapRequest",
                    controller: {
                        method: fallbackRequest.method,
                        url: fallbackRequest.url,
                    },
                });
                const errorResult = this.handleError(fallbackRequest, response, statusCode, e);
                (0, RequestTiming_1.finishRequestTiming)(true);
                if (WebframezHooks_1.WebframezHooks.hasListeners("http.request.error")) {
                    const pending = WebframezHooks_1.WebframezHooks.dispatch("http.request.error", {
                        operationId: httpOperationId,
                        name: `${fallbackRequest.method || "HTTP"} unmatched`,
                        status: "error",
                        error: e,
                        request: fallbackRequest,
                        response,
                        attributes: Object.assign(Object.assign({ "http.request.method": fallbackRequest.method || null, "http.response.status_code": statusCode }, requestTelemetryAttributes(fallbackRequest)), { "webframez.mode": this.mode }),
                    });
                    if (pending)
                        yield pending;
                }
                return errorResult;
            }
            (0, RequestTiming_1.bindTimingRequest)(request);
            if (res && typeof res.once === "function")
                (0, Request_1.bindRequestSignal)(request, res);
            if (res === null || res === void 0 ? void 0 : res.destroyed)
                return;
            return DataActivity_1.DataActivity.withRequest(request, () => DataActivity_1.DataActivity.withContext({ requestId: httpOperationId }, () => this.handleActivityRequest(request, res, httpOperationId)));
        });
    }
    handleActivityRequest(request, res, httpOperationId) {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            let routeOperationId = null;
            const routeDone = (0, RequestTiming_1.startTiming)("route");
            const route = this.dissolve(request);
            routeDone === null || routeDone === void 0 ? void 0 : routeDone();
            const response = new Response_1.Response({ mode: this.mode });
            if (res) {
                response.setServerResponse(res);
            }
            if (!route) {
                const notFoundResult = this.handleError(request, response, 404, "Not found '" + request.url + "' ...");
                (0, RequestTiming_1.finishRequestTiming)(false);
                if (WebframezHooks_1.WebframezHooks.hasListeners("http.request.end")) {
                    const pending = WebframezHooks_1.WebframezHooks.dispatch("http.request.end", {
                        operationId: httpOperationId,
                        name: `${request.method} unmatched`,
                        status: "ok",
                        request,
                        response,
                        attributes: Object.assign(Object.assign({ "http.request.method": request.method, "http.response.status_code": 404 }, requestTelemetryAttributes(request)), { "webframez.mode": this.mode }),
                    });
                    if (pending)
                        yield pending;
                }
                return notFoundResult;
            }
            if (!(route.component && typeof route.component === "function") && !(route.controller && route.method_name)) {
                const missingRouteResult = this.handleError(request, response, 404, "Missing route function ...");
                (0, RequestTiming_1.finishRequestTiming)(false);
                if (WebframezHooks_1.WebframezHooks.hasListeners("http.request.end")) {
                    const pending = WebframezHooks_1.WebframezHooks.dispatch("http.request.end", {
                        operationId: httpOperationId,
                        name: `${request.method} ${route.path}`,
                        status: "ok",
                        request,
                        response,
                        attributes: Object.assign(Object.assign({ "http.request.method": request.method, "http.response.status_code": 404, "url.template": route.path, "webframez.route": route.path }, requestTelemetryAttributes(request)), { "webframez.mode": this.mode }),
                    });
                    if (pending)
                        yield pending;
                }
                return missingRouteResult;
            }
            try {
                const middlewareDone = (0, RequestTiming_1.startTiming)("middleware");
                try {
                    yield this.handleMiddleware(route, request, response);
                }
                finally {
                    middlewareDone === null || middlewareDone === void 0 ? void 0 : middlewareDone();
                }
                if ((res === null || res === void 0 ? void 0 : res.destroyed) && !res.writableFinished)
                    return;
                if (request.method === "OPTIONS" && !request.skipOptionsForward) {
                    const optionsResult = this.handleReturn(request, response, "");
                    (0, RequestTiming_1.finishRequestTiming)(response.statusCode >= 500);
                    if (WebframezHooks_1.WebframezHooks.hasListeners("http.request.end")) {
                        const pending = WebframezHooks_1.WebframezHooks.dispatch("http.request.end", {
                            operationId: httpOperationId,
                            name: `${request.method} ${route.path}`,
                            status: "ok",
                            request,
                            response,
                            attributes: Object.assign(Object.assign({ "http.request.method": request.method, "http.response.status_code": response.statusCode || 200, "url.template": route.path, "webframez.route": route.path }, requestTelemetryAttributes(request)), { "webframez.mode": this.mode }),
                        });
                        if (pending)
                            yield pending;
                    }
                    return optionsResult;
                }
                let result = null;
                routeOperationId = WebframezHooks_1.WebframezHooks.createOperationId("route");
                const handlerKey = route.controller && route.method_name
                    ? `${route.controller.name || "Controller"}@${route.method_name}`
                    : "component";
                (0, RequestTiming_1.startHandlerTiming)(handlerKey);
                if (WebframezHooks_1.WebframezHooks.hasListeners("route.handler.start")) {
                    const pending = WebframezHooks_1.WebframezHooks.dispatch("route.handler.start", {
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
                    if (pending)
                        yield pending;
                }
                if (route.controller && route.method_name) {
                    const controllerInstance = new route.controller();
                    if (!controllerInstance[route.method_name]) {
                        const unknownMethodResult = this.handleError(request, response, 404, "Unknown method '" + route.method_name + "'.");
                        (0, RequestTiming_1.finishRequestTiming)(false, true);
                        if (WebframezHooks_1.WebframezHooks.hasListeners("route.handler.error")) {
                            const pending = WebframezHooks_1.WebframezHooks.dispatch("route.handler.error", {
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
                            if (pending)
                                yield pending;
                        }
                        if (WebframezHooks_1.WebframezHooks.hasListeners("http.request.end")) {
                            const pending = WebframezHooks_1.WebframezHooks.dispatch("http.request.end", {
                                operationId: httpOperationId,
                                name: `${request.method} ${route.path}`,
                                status: "ok",
                                request,
                                response,
                                attributes: Object.assign(Object.assign({ "http.request.method": request.method, "http.response.status_code": 404, "url.template": route.path, "webframez.route": route.path }, requestTelemetryAttributes(request)), { "webframez.mode": this.mode }),
                            });
                            if (pending)
                                yield pending;
                        }
                        return unknownMethodResult;
                    }
                    result = yield DataActivity_1.DataActivity.withContext({ source: { type: "http", name: route.path } }, () => controllerInstance[route.method_name].bind(controllerInstance)(request, response));
                }
                else {
                    result = yield DataActivity_1.DataActivity.withContext({ source: { type: "http", name: route.path } }, () => route.component(request, response));
                }
                const returnResult = this.handleReturn(request, response, result);
                (0, RequestTiming_1.finishRequestTiming)(response.statusCode >= 500);
                if (WebframezHooks_1.WebframezHooks.hasListeners("route.handler.end")) {
                    const pending = WebframezHooks_1.WebframezHooks.dispatch("route.handler.end", {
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
                    if (pending)
                        yield pending;
                }
                if (WebframezHooks_1.WebframezHooks.hasListeners("http.request.end")) {
                    const pending = WebframezHooks_1.WebframezHooks.dispatch("http.request.end", {
                        operationId: httpOperationId,
                        name: `${request.method} ${route.path}`,
                        status: "ok",
                        request,
                        response,
                        attributes: Object.assign(Object.assign({ "http.request.method": request.method, "http.response.status_code": response.statusCode || 200, "url.template": route.path, "webframez.route": route.path }, requestTelemetryAttributes(request)), { "webframez.mode": this.mode }),
                    });
                    if (pending)
                        yield pending;
                }
                return returnResult;
            }
            catch (e) {
                if (this.isMiddlewareRejectSignal(e)) {
                    // Preserve the explicit reject(status, body) API used by existing consumers.
                    // A regular reject(reason) continues through the standard error handler.
                    let middlewareErrorResult;
                    if (e.statusCode && e.body !== undefined) {
                        if (typeof e.body === "object" && e.body !== null && !Buffer.isBuffer(e.body)) {
                            response.header("content-type", "application/json");
                        }
                        response.status(e.statusCode).send(e.body);
                        middlewareErrorResult = this.handleReturn(request, response, e.body);
                    }
                    else {
                        middlewareErrorResult = this.handleError(request, response, (_a = e.statusCode) !== null && _a !== void 0 ? _a : (response.statusCode >= 400 ? response.statusCode : ErrorHandler_1.ErrorHandler.httpStatus(e.reason)), e.reason);
                    }
                    (0, RequestTiming_1.finishRequestTiming)(true);
                    if (WebframezHooks_1.WebframezHooks.hasListeners("http.request.error")) {
                        const pending = WebframezHooks_1.WebframezHooks.dispatch("http.request.error", {
                            operationId: httpOperationId,
                            name: `${request.method} ${route.path}`,
                            status: "error",
                            error: e.reason || e,
                            request,
                            response,
                            attributes: Object.assign(Object.assign({ "http.request.method": request.method, "http.response.status_code": response.statusCode, "url.template": route.path, "webframez.route": route.path }, requestTelemetryAttributes(request)), { "webframez.mode": this.mode }),
                        });
                        if (pending)
                            yield pending;
                    }
                    return middlewareErrorResult;
                }
                yield ErrorHandler_1.ErrorHandler.report(e, {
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
                const errorResult = this.handleError(request, response, ErrorHandler_1.ErrorHandler.httpStatus(e), e);
                (0, RequestTiming_1.finishRequestTiming)(true);
                if (routeOperationId) {
                    if (WebframezHooks_1.WebframezHooks.hasListeners("route.handler.error")) {
                        const pending = WebframezHooks_1.WebframezHooks.dispatch("route.handler.error", {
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
                        if (pending)
                            yield pending;
                    }
                }
                if (WebframezHooks_1.WebframezHooks.hasListeners("http.request.error")) {
                    const pending = WebframezHooks_1.WebframezHooks.dispatch("http.request.error", {
                        operationId: httpOperationId,
                        name: `${request.method} ${route.path}`,
                        status: "error",
                        error: e,
                        request,
                        response,
                        attributes: Object.assign(Object.assign({ "http.request.method": request.method, "http.response.status_code": response.statusCode, "url.template": route.path, "webframez.route": route.path }, requestTelemetryAttributes(request)), { "webframez.mode": this.mode }),
                    });
                    if (pending)
                        yield pending;
                }
                return errorResult;
            }
        });
    }
    handleMiddleware(route, request, response) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!route || !route.options || !route.options.middleware || route.options.middleware.length < 1) {
                return;
            }
            for (let middlewareKey of route.options.middleware) {
                const middleware = typeof middlewareKey === "function" ? middlewareKey : this.kernel.middleware[middlewareKey];
                if (!middleware) {
                    throw new Error("Unknown middleware `" + middlewareKey + "` ...");
                }
                yield new Promise((resolve, reject) => {
                    try {
                        Promise.resolve(middleware(resolve, (reason, body) => reject(this.createMiddlewareRejectSignal(reason, body)), request, response)).catch(reject);
                    }
                    catch (e) {
                        reject(e);
                    }
                });
            }
        });
    }
    /**
     * Runs registered kernel middleware outside a regular route definition.
     * Package-provided multiplexing endpoints can use this while preserving
     * the router's existing next/reject behavior.
     */
    runMiddleware(middlewareKeys, request, response) {
        return __awaiter(this, void 0, void 0, function* () {
            const middleware = Array.from(new Set((middlewareKeys || []).filter((key) => typeof key === "string" && key.trim() !== "")));
            yield this.handleMiddleware({
                path: request.pathname || request.url || "",
                options: { middleware },
            }, request, response);
        });
    }
    mapRequest(req, options) {
        return __awaiter(this, void 0, void 0, function* () {
            const request = new Request_1.Request();
            if (!req && this.mode === "aws-lambda" && options && options.event) {
                request.method = options.event.requestContext.http.method;
                request.url =
                    options.event.rawPath +
                        (options.event.rawQueryString && options.event.rawQueryString.trim() !== "" ? "?" + options.event.rawQueryString : "");
                request.headers = options.event.headers;
                request.query = options.event.queryStringParameters ? options.event.queryStringParameters : {};
                request.bodyPlain = options && options.event && options.event.body ? options.event.body : "";
            }
            else if (req && req instanceof http_1.IncomingMessage) {
                const parsedUrl = req.url ? url_1.default.parse(req.url) : null;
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
                    const parsedBody = yield this.parseRequestBody(req);
                    request.bodyPlain = parsedBody ? parsedBody.plain : "";
                    request.body = parsedBody ? parsedBody.parsed : {};
                }
                else {
                    request.bodyPlain = "";
                    request.body = {};
                }
            }
            return request;
        });
    }
    parseRequestBody(req) {
        return __awaiter(this, void 0, void 0, function* () {
            return new Promise((resolve, reject) => {
                let settled = false;
                const safeResolve = (value) => {
                    if (settled)
                        return;
                    settled = true;
                    resolve(value);
                };
                const safeReject = (error) => {
                    if (settled)
                        return;
                    settled = true;
                    reject(error);
                };
                const contentType = req.headers["content-type"] || "";
                if (contentType.includes("multipart/form-data")) {
                    safeResolve({ plain: {}, parsed: {} });
                    return;
                }
                const chunks = [];
                let bodyLength = 0;
                const maxBodySize = this.maxRequestBodySizeBytes;
                req.on("data", (chunk) => {
                    // Keep draining the socket after rejection without buffering any further bytes.
                    if (settled)
                        return;
                    const chunkBuffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    bodyLength += chunkBuffer.length;
                    if (maxBodySize !== null && maxBodySize !== undefined && maxBodySize >= 0 && bodyLength > maxBodySize) {
                        chunks.length = 0;
                        const error = new Error("Payload too large");
                        error.statusCode = 413;
                        safeReject(error);
                        return;
                    }
                    chunks.push(chunkBuffer);
                });
                req.on("end", () => {
                    if (settled)
                        return;
                    const body = Buffer.concat(chunks);
                    chunks.length = 0;
                    // Content-Type Verarbeitung
                    if (contentType.includes("application/json")) {
                        try {
                            const text = body.toString();
                            safeResolve({ plain: body, parsed: text && text.trim() !== "" ? JSON.parse(text) : {} });
                        }
                        catch (e) {
                            const error = new Error("Invalid JSON");
                            error.statusCode = 400;
                            safeReject(error);
                        }
                    }
                    else if (contentType.includes("application/x-www-form-urlencoded")) {
                        safeResolve({ plain: body, parsed: querystring_1.default.parse(body.toString()) });
                    }
                    else {
                        safeResolve({ plain: body, parsed: body.toString() });
                    }
                });
                req.on("error", (err) => {
                    safeReject(err);
                });
            });
        });
    }
    handleReturn(request, response, body) {
        if (response.res && response.res instanceof http_1.ServerResponse) {
            if (!response.res.writableEnded)
                response.end();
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
    handleError(request, response, statusCode, error) {
        if (error) {
            console.error(error);
        }
        if (response.res && response.res instanceof http_1.ServerResponse && response.res.writableEnded) {
            return;
        }
        const errorMessage = ErrorHandler_1.ErrorHandler.publicMessage(error, statusCode);
        let data = "";
        const typeHeader = Object.keys(response.headers).find((key) => key.toLowerCase() === "content-type") || "Content-Type";
        const contentType = response.headers[typeHeader] || request.headers["content-type"] || "";
        if (contentType.includes("application/json")) {
            response.header(typeHeader, "application/json");
            data = {
                status: "error",
                message: errorMessage,
            };
        }
        else {
            response.header(typeHeader, "text/html");
            data = "<div>" + errorMessage.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;") + "</div>";
        }
        response.status(statusCode).send(data);
        return this.handleReturn(request, response, data);
    }
}
exports.Router = new RouterFacade();
