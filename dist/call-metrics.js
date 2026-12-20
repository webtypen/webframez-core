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
Object.defineProperty(exports, "__esModule", { value: true });
exports.startCallMetrics = exports.upperMs = exports.timeRegisteredApiCall = exports.refineApiCall = exports.setRequestEnvironment = void 0;
const node_crypto_1 = require("node:crypto");
const node_https_1 = require("node:https");
const node_http_1 = require("node:http");
const node_perf_hooks_1 = require("node:perf_hooks");
const ApiTiming_1 = require("./Hooks/ApiTiming");
const EnvironmentLoad_1 = require("./Hooks/EnvironmentLoad");
const RequestTiming_1 = require("./Hooks/RequestTiming");
const WebframezHooks_1 = require("./Hooks/WebframezHooks");
var RequestTiming_2 = require("./Hooks/RequestTiming");
Object.defineProperty(exports, "setRequestEnvironment", { enumerable: true, get: function () { return RequestTiming_2.setRequestEnvironment; } });
var ApiTiming_2 = require("./Hooks/ApiTiming");
Object.defineProperty(exports, "refineApiCall", { enumerable: true, get: function () { return ApiTiming_2.refineApiCall; } });
Object.defineProperty(exports, "timeRegisteredApiCall", { enumerable: true, get: function () { return ApiTiming_2.timeApiCall; } });
exports.upperMs = Object.freeze([1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, Infinity]);
const period = 30000;
const layers = ["http.request", "route.handler", "queue.job", "api.function"];
let active = false;
function post(url, token, body) {
    return new Promise((resolve) => {
        const send = url.protocol === "https:" ? node_https_1.request : node_http_1.request;
        const req = send(url, {
            method: "POST",
            agent: false,
            maxHeaderSize: 4096,
            headers: {
                authorization: "Bearer " + token,
                "content-type": "application/json",
                "content-length": Buffer.byteLength(body),
            },
        }, (res) => {
            resolve(res.statusCode === 200 && res.headers["x-wfz-calls"] === "1" ? String(res.headers["x-wfz-load"] || "base") : false);
            res.destroy();
        });
        const timeout = setTimeout(() => req.destroy(new Error("timeout")), 2000);
        req.once("error", () => resolve(false));
        req.once("close", () => {
            clearTimeout(timeout);
            resolve(false);
        });
        req.end(body);
    }).catch(() => false);
}
function startCallMetrics(options) {
    if (!options.enabled || options.existingCallMetricsEnabled)
        return;
    if (active)
        throw new Error("Call metrics already active");
    const { token, revision, catalog } = options;
    const url = new URL(options.endpoint);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !/^[a-f0-9]{64}$/.test(token) ||
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        catalog.length > 60 ||
        new Set(catalog).size !== catalog.length ||
        catalog.some((k) => !/^(http\.request|route\.handler|queue\.job|api\.function):[A-Za-z_][A-Za-z0-9_.@-]{0,95}$/.test(k)))
        throw new Error("Invalid call metrics configuration");
    const load = options.environmentLoad;
    const mask = ((load === null || load === void 0 ? void 0 : load.http) ? 1 : 0) | ((load === null || load === void 0 ? void 0 : load.sockets) ? 2 : 0);
    const key = (load === null || load === void 0 ? void 0 : load.key) || "";
    if (mask && !/^[0-9a-f]{64}$/.test(key))
        throw Error("Invalid environment pseudonym key");
    active = true;
    const keyId = mask ? (0, node_crypto_1.createHash)("sha256").update(key).digest("hex").slice(0, 16) : "";
    const catalogHash = (0, node_crypto_1.createHash)("sha256").update(JSON.stringify(catalog)).digest("hex");
    const ids = layers.map(() => new Map());
    catalog.forEach((entry, index) => {
        const [layer, key] = entry.split(":");
        ids[layers.findIndex(name => name === layer)].set(key, index + 4);
    });
    const starts = new Map();
    const count = (n) => Math.min(2147483647, n);
    const windowAt = (slot, previous) => ({ load: mask ? new EnvironmentLoad_1.EnvironmentLoad(previous) : undefined, slot, rows: [], overflow: 0, samples: 0 });
    let current = windowAt(Math.floor(Date.now() / period));
    let pending;
    let drops = 0, gaps = 0;
    let busy = false, requested = false, closed = false;
    // Keep only the newest completed window. A late timer must never
    // change the timestamp of a sample or replay an unbounded idle period.
    function advance(slot) {
        if (slot <= current.slot)
            return;
        if (pending) {
            gaps = count(gaps + 1);
            drops = count(drops + pending.samples);
        }
        const skipped = slot - current.slot - 1;
        if (skipped) {
            gaps = count(gaps + skipped);
            drops = count(drops + current.samples);
        }
        pending = skipped ? windowAt(slot - 1, current.load) : current;
        current = windowAt(slot, current.load);
    }
    const record = (layer, key, ms, error, wait = 0, ops = 0, completed = Date.now()) => {
        const slot = Math.floor(completed / period);
        if (slot < current.slot) {
            drops = count(drops + 1);
            return;
        }
        advance(slot);
        const us = Math.round(ms * 1000);
        const { rows } = current;
        const id = typeof key === "string" && key.length <= 96 ? ids[layer].get(key) : undefined;
        if ((mask & 1) && layer !== 2 && (layer !== 1 || id !== undefined)) {
            const scope = (0, RequestTiming_1.currentEnvironment)();
            if (layer !== 1)
                current.load.request(scope, layer === 3, us, error);
            if (scope && id !== undefined && layer !== 0)
                current.load.hit(scope, id);
        }
        if (id === undefined)
            current.overflow = count(current.overflow + 1);
        const index = id !== null && id !== void 0 ? id : layer;
        let row = rows[index];
        if (!row) {
            row = [index, 0, 0, 0, 0, ...exports.upperMs.map(() => 0)];
            rows[index] = row;
        }
        let bucket = 5;
        while (ms > exports.upperMs[bucket - 5])
            bucket++;
        if (row[bucket] >= 2147483647) {
            drops = count(drops + 1);
            return;
        }
        row[1] += Number(error);
        row[2] += us;
        row[3] += Math.round(wait * 1000);
        row[4] += ops;
        row[bucket]++;
        current.samples++;
    };
    (0, ApiTiming_1.observeApiCalls)((key, ms, error) => record(3, key, ms, error));
    (0, RequestTiming_1.observeRequests)(record, !!(mask & 1));
    function connectSocket(identity) {
        let scope = (0, EnvironmentLoad_1.validScope)(identity) ? identity : "unknown";
        let ended = false;
        function sample(kind, value = 1, bytes = 0) {
            if (ended || closed)
                return;
            const slot = Math.floor(Date.now() / period);
            advance(slot);
            if (slot < current.slot && kind !== "open" && kind !== "close") {
                drops = count(drops + 1);
                return;
            }
            scope = current.load.socket(scope, kind, value, bytes);
            if (kind === "close")
                ended = true;
        }
        sample("open");
        return sample;
    }
    const off = [
        WebframezHooks_1.WebframezHooks.on("queue.job.start", ({ context }) => {
            var _a;
            if (starts.size >= 4096) {
                drops = count(drops + 1);
                return;
            }
            const key = (_a = context.attributes) === null || _a === void 0 ? void 0 : _a["webframez.queue.job"];
            starts.set(context.operationId, { at: node_perf_hooks_1.performance.now(), key: typeof key === "string" && key.length <= 96 ? key : null });
        }),
        ...["end", "error"].map(phase => WebframezHooks_1.WebframezHooks.on(`queue.job.${phase}`, ({ context }) => {
            var _a;
            const start = starts.get(context.operationId);
            if (!start)
                return;
            starts.delete(context.operationId);
            const failed = phase === "error" || Number((_a = context.attributes) === null || _a === void 0 ? void 0 : _a["http.response.status_code"]) >= 500;
            record(2, start.key, node_perf_hooks_1.performance.now() - start.at, failed);
        })),
    ];
    let negotiated = false;
    function sendPending() {
        return __awaiter(this, void 0, void 0, function* () {
            for (const [key, start] of starts)
                if (node_perf_hooks_1.performance.now() - start.at > 3600000) {
                    starts.delete(key);
                    drops = count(drops + 1);
                }
            const now = Math.floor(Date.now() / period);
            advance(now);
            if (!pending || now <= pending.slot)
                return;
            const { slot, rows, overflow, samples, load: detail } = pending;
            pending = undefined;
            const batch = { v: 1, catalog: catalogHash, revision, slot, drops, gaps, overflow, rows: rows.filter(Boolean) };
            drops = gaps = 0;
            let body = JSON.stringify(batch);
            if (detail && negotiated) {
                const load = Object.assign({ keyId }, detail.encode(key, mask));
                const valid = (row) => row.every(n => Number.isSafeInteger(n) && n >= 0 && n < Math.pow(2, 44));
                if (valid(load.unknown) && valid(load.other) && load.top.every(([, row]) => valid(row))) {
                    const extended = JSON.stringify(Object.assign(Object.assign({}, batch), { load }));
                    if (extended.length <= 16384)
                        body = extended;
                }
            }
            const ack = body.length <= 16384 && ((yield post(url, token, body)) || (!closed && (yield post(url, token, body))));
            negotiated = !!mask && ack === "1-" + keyId;
            if (ack)
                return;
            gaps = count(gaps + batch.gaps + 1);
            drops = count(drops + batch.drops + samples);
        });
    }
    function flush() {
        return __awaiter(this, void 0, void 0, function* () {
            if (closed)
                return;
            if (busy) {
                requested = true;
                return;
            }
            busy = true;
            try {
                do {
                    requested = false;
                    yield sendPending();
                } while (requested && !closed);
            }
            finally {
                busy = false;
            }
        });
    }
    let timer;
    function schedule() {
        timer = setTimeout(() => {
            void flush();
            schedule();
        }, period - (Date.now() % period));
        timer.unref();
    }
    schedule();
    return {
        flush,
        connectSocket: mask & 2 ? connectSocket : undefined,
        stop() {
            if (closed)
                return;
            closed = true;
            clearTimeout(timer);
            off.forEach((f) => f());
            (0, ApiTiming_1.observeApiCalls)();
            (0, RequestTiming_1.observeRequests)();
            starts.clear();
            current.rows.length = 0;
            pending = undefined;
            active = false;
        },
    };
}
exports.startCallMetrics = startCallMetrics;
