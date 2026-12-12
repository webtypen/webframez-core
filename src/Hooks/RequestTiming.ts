import { AsyncLocalStorage } from "async_hooks";
import { performance } from "perf_hooks";
import { WebframezHooks } from "./WebframezHooks";

type Durations = {
    started: number;
    route: number;
    middleware: number;
    database: number;
    queries: number;
};

const timings = new AsyncLocalStorage<Durations>();

export function withRequestTiming<T>(run: () => T): T {
    if (!WebframezHooks.hasListeners("http.request.end") && !WebframezHooks.hasListeners("http.request.error")) return run();
    return timings.run({ started: performance.now(), route: 0, middleware: 0, database: 0, queries: 0 }, run);
}

export function startTiming(phase: "route" | "middleware" | "database") {
    const current = timings.getStore();
    if (!current) return;
    if (phase === "database") current.queries++;
    const start = performance.now();
    return () => { current[phase] += performance.now() - start; };
}

export function timingAttributes() {
    const current = timings.getStore();
    if (!current) return {};
    return {
        "webframez.request.duration_ms": performance.now() - current.started,
        "webframez.route.match_ms": current.route,
        "webframez.middleware.duration_ms": current.middleware,
        "webframez.database.duration_ms": current.database,
        "webframez.database.query_count": current.queries,
    };
}
