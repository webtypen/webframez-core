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
