"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.timingAttributes = exports.startTiming = exports.withRequestTiming = void 0;
const async_hooks_1 = require("async_hooks");
const perf_hooks_1 = require("perf_hooks");
const WebframezHooks_1 = require("./WebframezHooks");
const timings = new async_hooks_1.AsyncLocalStorage();
function withRequestTiming(run) {
    if (!WebframezHooks_1.WebframezHooks.hasListeners("http.request.end") && !WebframezHooks_1.WebframezHooks.hasListeners("http.request.error"))
        return run();
    return timings.run({ started: perf_hooks_1.performance.now(), route: 0, middleware: 0, database: 0, queries: 0 }, run);
}
exports.withRequestTiming = withRequestTiming;
function startTiming(phase) {
    const current = timings.getStore();
    if (!current)
        return;
    if (phase === "database")
        current.queries++;
    const start = perf_hooks_1.performance.now();
    return () => { current[phase] += perf_hooks_1.performance.now() - start; };
}
exports.startTiming = startTiming;
function timingAttributes() {
    const current = timings.getStore();
    if (!current)
        return {};
    return {
        "webframez.request.duration_ms": perf_hooks_1.performance.now() - current.started,
        "webframez.route.match_ms": current.route,
        "webframez.middleware.duration_ms": current.middleware,
        "webframez.database.duration_ms": current.database,
        "webframez.database.query_count": current.queries,
    };
}
exports.timingAttributes = timingAttributes;
