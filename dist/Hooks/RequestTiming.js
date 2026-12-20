"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.timingAttributes = exports.startTiming = exports.withRequestTiming = exports.finishRequestTiming = exports.startHandlerTiming = exports.observeRequests = exports.currentEnvironment = exports.setRequestEnvironment = exports.bindTimingRequest = void 0;
const EnvironmentLoad_1 = require("./EnvironmentLoad");
const async_hooks_1 = require("async_hooks");
const perf_hooks_1 = require("perf_hooks");
const WebframezHooks_1 = require("./WebframezHooks");
const timings = new async_hooks_1.AsyncLocalStorage();
let observer;
let environments = false;
function bindTimingRequest(request) {
    if (!environments)
        return;
    const context = timings.getStore();
    if (context && context.observer === observer)
        context.request = request;
}
exports.bindTimingRequest = bindTimingRequest;
function setRequestEnvironment(request, envRef) {
    if (!environments)
        return;
    const context = timings.getStore();
    if (!(context === null || context === void 0 ? void 0 : context.observer) || context.request !== request || context.observer !== observer)
        return;
    if (!(0, EnvironmentLoad_1.validScope)(envRef) || (context.envRef !== undefined && context.envRef !== envRef))
        context.envRef = null;
    else
        context.envRef = envRef;
}
exports.setRequestEnvironment = setRequestEnvironment;
function currentEnvironment() {
    var _a;
    return ((_a = timings.getStore()) === null || _a === void 0 ? void 0 : _a.envRef) || undefined;
}
exports.currentEnvironment = currentEnvironment;
function observeRequests(next, track = false) {
    environments = track;
    observer = next;
}
exports.observeRequests = observeRequests;
function startHandlerTiming(key) {
    if (!observer)
        return;
    const current = timings.getStore();
    if (!current || current.observer !== observer)
        return;
    current.handler = key;
    current.handlerStarted = perf_hooks_1.performance.now();
}
exports.startHandlerTiming = startHandlerTiming;
function finishRequestTiming(failed, handlerFailed = failed) {
    if (!observer)
        return;
    const current = timings.getStore();
    if (!current || current.observer !== observer)
        return;
    current.observer = undefined;
    current.request = undefined;
    const end = perf_hooks_1.performance.now();
    const completed = Date.now();
    if (current.handlerStarted !== undefined) {
        observer(1, current.handler, end - current.handlerStarted, handlerFailed, 0, 0, completed);
    }
    observer(0, "all", end - current.started, failed, current.database, current.queries, completed);
    current.envRef = undefined;
}
exports.finishRequestTiming = finishRequestTiming;
function withRequestTiming(run) {
    if (!observer && !WebframezHooks_1.WebframezHooks.hasListeners("http.request.end") && !WebframezHooks_1.WebframezHooks.hasListeners("http.request.error"))
        return run();
    return timings.run({ observer, started: perf_hooks_1.performance.now(), route: 0, middleware: 0, database: 0, queries: 0 }, run);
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
