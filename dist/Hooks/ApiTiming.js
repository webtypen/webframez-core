"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.timeApiCall = exports.refineApiCall = exports.observeApiCalls = void 0;
const node_async_hooks_1 = require("node:async_hooks");
const node_perf_hooks_1 = require("node:perf_hooks");
let calls;
let observer;
function observeApiCalls(next) {
    calls === null || calls === void 0 ? void 0 : calls.disable();
    calls = next ? new node_async_hooks_1.AsyncLocalStorage() : undefined;
    observer = next;
}
exports.observeApiCalls = observeApiCalls;
/** Supply only a server-resolved registry key. Never a request argument. */
function refineApiCall(registeredKey) {
    const current = calls === null || calls === void 0 ? void 0 : calls.getStore();
    if (!current || current.refined || typeof registeredKey !== "string" || registeredKey.length > 96)
        return;
    current.key += "." + registeredKey;
    current.refined = true;
}
exports.refineApiCall = refineApiCall;
// HTTP, MCP and local agent dispatchers all enter this boundary with explicit
// registration metadata. Inherited activity context is never measured again.
function timeApiCall(scope, name, run) {
    const record = observer;
    if (!record || !calls)
        return run();
    const call = { key: scope + "." + name, refined: false };
    const start = node_perf_hooks_1.performance.now();
    const finish = (failed) => {
        if (observer === record)
            record(call.key, node_perf_hooks_1.performance.now() - start, failed);
    };
    try {
        const result = calls.run(call, run);
        if (result instanceof Promise) {
            result.then(() => finish(false), () => finish(true));
        }
        else {
            finish(false);
        }
        return result;
    }
    catch (error) {
        finish(true);
        throw error;
    }
}
exports.timeApiCall = timeApiCall;
