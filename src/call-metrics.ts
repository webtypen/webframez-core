import { createHash } from "node:crypto";
import { request } from "node:https";
import { request as localRequest } from "node:http";
import { performance } from "node:perf_hooks";
import { observeApiCalls } from "./Hooks/ApiTiming";
import { observeRequests } from "./Hooks/RequestTiming";
import { WebframezHooks } from "./Hooks/WebframezHooks";

export { refineApiCall } from "./Hooks/ApiTiming";

export const upperMs = Object.freeze([1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, Infinity] as const);

export interface CallMetricsOptions {
    enabled?: boolean;
    existingCallMetricsEnabled?: boolean;
    endpoint: string;
    token: string;
    catalog: readonly string[];
    revision: number;
}

const period = 30000;
const layers = ["http.request", "route.handler", "queue.job", "api.function"] as const;
let active = false;

function post(url: URL, token: string, body: string) {
    return new Promise<boolean>((resolve) => {
        const send = url.protocol === "https:" ? request : localRequest;
        const req = send(
            url,
            {
                method: "POST",
                agent: false,
                maxHeaderSize: 4096,
                headers: {
                    authorization: "Bearer " + token,
                    "content-type": "application/json",
                    "content-length": Buffer.byteLength(body),
                },
            },
            (res) => {
                resolve(res.statusCode === 200 && res.headers["x-wfz-calls"] === "1");
                res.destroy();
            },
        );
        const timeout = setTimeout(() => req.destroy(new Error("timeout")), 2000);
        req.once("error", () => resolve(false));
        req.once("close", () => {
            clearTimeout(timeout);
            resolve(false);
        });
        req.end(body);
    }).catch(() => false);
}

export function startCallMetrics(options: CallMetricsOptions) {
    if (!options.enabled || options.existingCallMetricsEnabled) return;
    if (active) throw new Error("Call metrics already active");
    const { token, revision, catalog } = options;
    const url = new URL(options.endpoint);
    if (
        (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !/^[a-f0-9]{64}$/.test(token) ||
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        catalog.length > 60 ||
        new Set(catalog).size !== catalog.length ||
        catalog.some((k) => !/^(http\.request|route\.handler|queue\.job|api\.function):[A-Za-z_][A-Za-z0-9_.@-]{0,95}$/.test(k))
    )
        throw new Error("Invalid call metrics configuration");
    active = true;
    const catalogHash = createHash("sha256").update(JSON.stringify(catalog)).digest("hex");
    const ids = layers.map(() => new Map<string, number>());
    catalog.forEach((entry, index) => {
        const [layer, key] = entry.split(":");
        ids[layers.findIndex(name => name === layer)].set(key, index + 4);
    });
    const starts = new Map<string, { at: number; key: unknown }>();
    const rows: number[][] = [];
    let drops = 0,
        gaps = 0,
        overflow = 0,
        busy = false,
        closed = false;
    const count = (n: number) => Math.min(2147483647, n);
    const record = (layer: number, key: unknown, ms: number, error: boolean, wait = 0, ops = 0) => {
        const id = typeof key === "string" && key.length <= 96 ? ids[layer].get(key) : undefined;
        if (id === undefined) overflow = count(overflow + 1);
        const index = id ?? layer;
        let row = rows[index];
        if (!row) {
            row = [index, 0, 0, 0, 0, ...upperMs.map(() => 0)];
            rows[index] = row;
        }
        let bucket = 5;
        while (ms > upperMs[bucket - 5]) bucket++;
        if (row[bucket] >= 2147483647) {
            drops = count(drops + 1);
            return;
        }
        row[1] += Number(error);
        row[2] += Math.round(ms * 1000);
        row[3] += Math.round(wait * 1000);
        row[4] += ops;
        row[bucket]++;
    };
    observeApiCalls((key, ms, error) => record(3, key, ms, error));
    observeRequests(record);
    const off = [
        WebframezHooks.on("queue.job.start", ({ context }) => {
            if (starts.size >= 4096) {
                drops = count(drops + 1);
                return;
            }
            const key = context.attributes?.["webframez.queue.job"];
            starts.set(context.operationId, { at: performance.now(), key: typeof key === "string" && key.length <= 96 ? key : null });
        }),
        ...(["end", "error"] as const).map(phase =>
            WebframezHooks.on(`queue.job.${phase}`, ({ context }) => {
                const start = starts.get(context.operationId);
                if (!start) return;
                starts.delete(context.operationId);
                const failed = phase === "error" || Number(context.attributes?.["http.response.status_code"]) >= 500;
                record(2, start.key, performance.now() - start.at, failed);
            })
        ),
    ];
    let slot = Math.floor(Date.now() / period);
    async function flush() {
        if (closed || busy) return;
        for (const [key, start] of starts)
            if (performance.now() - start.at > 3600000) {
                starts.delete(key);
                drops = count(drops + 1);
            }
        const next = Math.floor(Date.now() / period);
        if (next <= slot) return;
        gaps = count(gaps + next - slot - 1);
        const batch = { v: 1, catalog: catalogHash, revision, slot, drops, gaps, overflow, rows: rows.filter(Boolean) };
        slot = next;
        rows.length = 0;
        drops = gaps = overflow = 0;
        busy = true;
        try {
            const body = JSON.stringify(batch);
            if (body.length <= 16384 && ((await post(url, token, body)) || (!closed && (await post(url, token, body))))) return;
            gaps = count(gaps + batch.gaps + 1);
            drops = count(drops + batch.drops + batch.rows.reduce((n, r) => n + r.slice(5).reduce((a, b) => a + b, 0), 0));
        } finally {
            busy = false;
        }
    }
    let timer: NodeJS.Timeout;
    function schedule() {
        timer = setTimeout(
            () => {
                void flush();
                schedule();
            },
            period - (Date.now() % period),
        );
        timer.unref();
    }
    schedule();
    return {
        flush,
        stop() {
            if (closed) return;
            closed = true;
            clearTimeout(timer);
            off.forEach((f) => f());
            observeApiCalls();
            observeRequests();
            starts.clear();
            rows.length = 0;
            active = false;
        },
    };
}
