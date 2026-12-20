import { validScope } from "./EnvironmentLoad";
import { AsyncLocalStorage } from "async_hooks";
import { performance } from "perf_hooks";
import { WebframezHooks } from "./WebframezHooks";

type Observer = (layer: 0 | 1, key: string, ms: number, failed: boolean, wait: number, queries: number, completed: number) => void;

type Durations = {
    observer?: Observer;
    request?: object;
    envRef?: string | null;
    handler?: string;
    handlerStarted?: number;
    started: number;
    route: number;
    middleware: number;
    database: number;
    queries: number;
};

const timings = new AsyncLocalStorage<Durations>();

let observer: Observer | undefined;

let environments = false;

export function bindTimingRequest(request: object) {
    if (!environments) return;
    const context = timings.getStore();
    if (context && context.observer === observer) context.request = request;
}

export function setRequestEnvironment(request: object, envRef: string) {
    if (!environments) return;
    const context = timings.getStore();
    if (!context?.observer || context.request !== request || context.observer !== observer) return;
    if (!validScope(envRef) || (context.envRef !== undefined && context.envRef !== envRef)) context.envRef = null;
    else context.envRef = envRef;
}

export function currentEnvironment() {
    return timings.getStore()?.envRef || undefined;
}

export function observeRequests(next?: Observer, track = false) {
    environments = track;
    observer = next;
}

export function startHandlerTiming(key: string) {
    if (!observer) return;
    const current = timings.getStore();
    if (!current || current.observer !== observer) return;
    current.handler = key;
    current.handlerStarted = performance.now();
}

export function finishRequestTiming(failed: boolean, handlerFailed = failed) {
    if (!observer) return;
    const current = timings.getStore();
    if (!current || current.observer !== observer) return;
    current.observer = undefined;
    current.request = undefined;
    const end = performance.now();
    const completed = Date.now();
    if (current.handlerStarted !== undefined) {
        observer(1, current.handler!, end - current.handlerStarted, handlerFailed, 0, 0, completed);
    }
    observer(0, "all", end - current.started, failed, current.database, current.queries, completed);
    current.envRef = undefined;
}

export function withRequestTiming<T>(run: () => T): T {
    if (!observer && !WebframezHooks.hasListeners("http.request.end") && !WebframezHooks.hasListeners("http.request.error")) return run();
    return timings.run({ observer, started: performance.now(), route: 0, middleware: 0, database: 0, queries: 0 }, run);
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
