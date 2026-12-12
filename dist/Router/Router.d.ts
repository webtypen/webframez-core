/// <reference types="node" />
import { IncomingMessage, ServerResponse } from "http";
import { Response } from "./Response";
import { Request } from "./Request";
type RouteObject = {
    path: string;
    component?: any;
    controller?: any;
    method_name?: string;
    options: {
        [key: string]: any;
    };
    params?: object;
};
type RouteStore = Record<string, RouteObject[]>;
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
declare class RouterFacade {
    /**
     * Basename
     */
    basename: string | null;
    /**
     * Kernel-Class
     */
    kernel: any | null;
    /**
     * Mode
     */
    mode: any | null;
    maxRequestBodySizeBytes: number | null;
    private routeIndexes;
    private routeStores;
    private domainFilters;
    private routePatternCache;
    private domainRegexCache;
    private createRouteStores;
    private exposeRouteStore;
    get routesGET(): RouteStore;
    set routesGET(routes: RouteStore);
    get routesHEAD(): RouteStore;
    set routesHEAD(routes: RouteStore);
    get routesPOST(): RouteStore;
    set routesPOST(routes: RouteStore);
    get routesPUT(): RouteStore;
    set routesPUT(routes: RouteStore);
    get routesPATCH(): RouteStore;
    set routesPATCH(routes: RouteStore);
    get routesDELETE(): RouteStore;
    set routesDELETE(routes: RouteStore);
    /**
     * Load the application-routes
     */
    init(options?: any): void;
    /**
     * Dissolves 'MyController@myFunction'
     *
     * @param str
     */
    dissolveStringComponent(str: string, path: string): {
        controller: any;
        method_name: string;
    };
    /**
     * Register a route
     *
     * @param type
     * @param path
     * @param component
     * @param options
     */
    register(type: string, path: string, component: any, options: object): void;
    private indexRouteGroup;
    private routeCandidates;
    /**
     * Loads the matching route based on the request-url
     *
     * @param req
     * @returns
     */
    dissolve(req: Request): RouteObject | null;
    /**
     * Extrahiert die Parameterwerte aus einer URL basierend auf einem Routenpfad.
     * @param {string} path - Der Routenpfad.
     * @param {Array} match - Das Match-Array des regulären Ausdrucks.
     * @returns {Object} - Ein Objekt mit den extrahierten Parametern.
     */
    extractParams(path: string, match: any): any;
    escapeRegexPart(value: string): string;
    buildRouteRegex(path: string, parameters?: RouteParameter[]): RegExp;
    private getRoutePattern;
    private getDomainRegex;
    normalizeDomainString(value: string): string | null;
    getRequestHostCandidates(request?: Request): string[];
    getRouteDomainFilters(routeObj: RouteObject): string[];
    private cachedDomainFilters;
    buildDomainRegex(domainFilter: string): RegExp;
    matchDomainFilter(hostname: string, domainFilter: string): RouteDomainMatchResult;
    resolveDomainMatch(routeObj: RouteObject, request?: Request, lookup?: {
        hosts?: string[];
    }): RouteDomainMatchResult;
    applyDomainMatchToRequest(request: Request, domainMatch: RouteDomainMatchResult): void;
    createMiddlewareRejectSignal(reason?: any, body?: any): MiddlewareRejectSignal;
    isMiddlewareRejectSignal(error: any): error is MiddlewareRejectSignal;
    /**
     * Dissolves the matching route based on the request-url and an object of routes
     *
     * @param routes
     * @param url
     * @returns
     */
    dissolveRoute(routes: any, url: string, request?: Request): any;
    /**
     * Processes a request
     *
     * @param req
     * @param res
     */
    handleRequest(req: null | IncomingMessage, res: null | ServerResponse, options?: any): Promise<any>;
    private handleRequestScoped;
    private handleActivityRequest;
    handleMiddleware(route: RouteObject, request: Request, response: Response): Promise<void>;
    /**
     * Runs registered kernel middleware outside a regular route definition.
     * Package-provided multiplexing endpoints can use this while preserving
     * the router's existing next/reject behavior.
     */
    runMiddleware(middlewareKeys: string[], request: Request, response: Response): Promise<void>;
    mapRequest(req: null | IncomingMessage, options?: any): Promise<Request>;
    parseRequestBody(req: IncomingMessage): Promise<unknown>;
    handleReturn(request: Request, response: Response, body: any): {
        statusCode: number;
        headers: {
            [key: string]: any;
        };
        body: string;
        isBase64Encoded?: undefined;
    } | {
        statusCode: number;
        headers: {
            [key: string]: any;
        };
        body: string;
        isBase64Encoded: boolean;
    } | undefined;
    handleError(request: Request, response: Response, statusCode: number, error: Error | string): {
        statusCode: number;
        headers: {
            [key: string]: any;
        };
        body: string;
        isBase64Encoded?: undefined;
    } | {
        statusCode: number;
        headers: {
            [key: string]: any;
        };
        body: string;
        isBase64Encoded: boolean;
    } | undefined;
}
export declare const Router: RouterFacade;
export {};
