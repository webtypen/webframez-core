"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Request = exports.bindRequestSignal = void 0;
const values = new WeakMap();
const controllers = new WeakMap();
function controllerFor(request) {
    let controller = controllers.get(request);
    if (!controller)
        controllers.set(request, controller = new AbortController());
    return controller;
}
/** IncomingMessage.close can indicate a completed upload. Only premature response close cancels work. */
function bindRequestSignal(request, response) {
    var _a, _b;
    const cleanup = () => {
        var _a;
        response.off("finish", cleanup);
        response.off("close", close);
        (_a = request.message) === null || _a === void 0 ? void 0 : _a.off("aborted", close);
    };
    const close = () => {
        cleanup();
        if (!response.writableFinished)
            controllerFor(request).abort();
    };
    response.once("finish", cleanup);
    response.once("close", close);
    (_a = request.message) === null || _a === void 0 ? void 0 : _a.once("aborted", close);
    if (response.destroyed || ((_b = request.message) === null || _b === void 0 ? void 0 : _b.aborted))
        close();
}
exports.bindRequestSignal = bindRequestSignal;
class Request {
    constructor() {
        this.method = "GET";
        this.url = "";
        this.headers = {};
        this.rawHeaders = {};
        this.body = null;
        this.bodyPlain = null;
        this.query = {};
        this.queryRaw = "";
        this.params = {};
        this.routeDomainMatch = null;
        this.routeDomainWildcard = null;
        this.files = {};
        this.socket = undefined;
        this.message = null;
        this.skipOptionsForward = false;
    }
    get signal() {
        return controllerFor(this).signal;
    }
    /** Share an in-flight read and its result only within this request. */
    memo(key, load) {
        const currentCache = values.get(this);
        const cache = currentCache !== null && currentCache !== void 0 ? currentCache : new Map();
        if (!currentCache)
            values.set(this, cache);
        const current = cache.get(key);
        if (current)
            return current;
        const value = Promise.resolve().then(() => {
            var _a;
            (_a = controllers.get(this)) === null || _a === void 0 ? void 0 : _a.signal.throwIfAborted();
            return load();
        });
        cache.set(key, value);
        value.catch(() => {
            if (cache.get(key) === value)
                cache.delete(key);
        });
        return value;
    }
    forget(key) {
        const cache = values.get(this);
        if (key === undefined)
            cache === null || cache === void 0 ? void 0 : cache.clear();
        else
            cache === null || cache === void 0 ? void 0 : cache.delete(key);
    }
    /**
     * Prevent the options request from getting an automatic 200 status code
     * @param status
     * @returns Response
     */
    setSkipOptionsForward(status) {
        this.skipOptionsForward = status;
        return this;
    }
}
exports.Request = Request;
