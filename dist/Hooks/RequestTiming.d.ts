type Observer = (layer: 0 | 1, key: string, ms: number, failed: boolean, wait: number, queries: number, completed: number) => void;
export declare function bindTimingRequest(request: object): void;
export declare function setRequestEnvironment(request: object, envRef: string): void;
export declare function currentEnvironment(): string | undefined;
export declare function observeRequests(next?: Observer, track?: boolean): void;
export declare function startHandlerTiming(key: string): void;
export declare function finishRequestTiming(failed: boolean, handlerFailed?: boolean): void;
export declare function withRequestTiming<T>(run: () => T): T;
export declare function startTiming(phase: "route" | "middleware" | "database"): (() => void) | undefined;
export declare function timingAttributes(): {
    "webframez.request.duration_ms"?: undefined;
    "webframez.route.match_ms"?: undefined;
    "webframez.middleware.duration_ms"?: undefined;
    "webframez.database.duration_ms"?: undefined;
    "webframez.database.query_count"?: undefined;
} | {
    "webframez.request.duration_ms": number;
    "webframez.route.match_ms": number;
    "webframez.middleware.duration_ms": number;
    "webframez.database.duration_ms": number;
    "webframez.database.query_count": number;
};
export {};
