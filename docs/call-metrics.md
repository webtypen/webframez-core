# Optional call metrics

Use one backend per process. The optional entry ships with Core and uses Node built-ins. The historic SigNoz artifact in dist has no active initializer. The separate @webtypen/webframez-telemetry 0.0.3 subscriber already records HTTP, route and queue durations. Pass its actual metrics state to the guard, or disable those metrics and any duplicate auto-instrumentation before selecting WSM. There is no automatic discovery of third-party subscribers. Do not initialize a second request resource sampler. Tracing and CPU profiling are unnecessary.

```ts
import { startCallMetrics, refineApiCall } from "@webtypen/webframez-core/call-metrics";

const calls = startCallMetrics({
    enabled: process.env.CALL_METRICS === "1",
    existingCallMetricsEnabled: false, // use the actual legacy switch if present
    endpoint: process.env.CALL_ENDPOINT!,
    token: process.env.CALL_TOKEN!,
    revision: 1,
    catalog: ["http.request:all", "route.handler:Orders@save", "queue.job:Rebuild",
              "api.function:shop.invoke", "api.function:shop.set_data.orders.update"]
});
// Inside shop.set_data after server-side registry resolution
// refineApiCall("orders.update");
// At shutdown use calls?.stop(). The partial window is discarded.
```

Initialize once before accepting work. Assign one secret per process slot, including separate workers. Only HTTPS is accepted outside IPv4 loopback. Keep the token (32 random bytes in lowercase hex) in secret storage. No credentials in the URL. No SDK, instrumentation timer or network activity is required by default.

ApiScopeRegistry, MCP and local agent dispatchers enter DataActivity.withContext with explicit apiFunction scope and name. Only that explicit boundary is measured. A direct handle call bypassing dispatch has no automatic metric. For shared operations call refineApiCall once with a canonical server-registered suffix after authorization. This changes the current series without creating a second call. Never pass request values. For example, in Simplebis the base key is simplebis-mcp-registry.simplebis.set_data. Map approved datatype and operation pairs to constant suffixes. A failed lookup stays on the base key.

## Timing and listener behavior

The router records HTTP duration and database totals from the existing request timing context. Handler timing starts after middleware. Both samples close before terminal listeners run, so time spent in those listeners is excluded. Preflight, missing routes and middleware rejection contribute only an HTTP sample. The collector ignores requests crossing a stop and restart. Connection aborts that bypass terminal handling do not produce samples.

HTTP and route aggregation now runs directly in the router. Manually emitting synthetic HTTP or handler events will only reach public hook subscribers. Queue timing still consumes queue job events. Public emit returns a Promise. Synchronous listeners now run consecutively in the same turn. Async listeners remain ordered and awaited. Be explicit about returning a Promise when later subscribers must wait for asynchronous work.

## Window protocol v1

POST /api/calls/v1/windows with Bearer authentication, JSON and Content-Length. The collector acknowledges a committed window with 200 and X-Wfz-Calls equal to 1. No redirects or fallback to another endpoint. Missing capability or any failure gets one identical retry, 2 s deadline per attempt. One batch in flight, no disk queue. At most 16 KiB, 4096 pending queue job starts (expire after an hour), 60 static catalog entries plus four overflow series. Each process sends a heartbeat even when idle. Restarts can lose partial intervals. Missing windows are gaps, never zeros.

The object contains v, revision, catalog (SHA-256 of JSON.stringify of the ordered catalog), slot (UTC Unix time divided by 30 seconds, rounded down), drops, gaps, overflow and rows. Drops count lost observations including failed deliveries, gaps count skipped or unacknowledged windows, overflow counts observations grouped under other. Loss counters saturate at 2147483647 and carry forward until acknowledged. A lost ACK can overstate loss. Each row is an array of series index, errors, duration sum in µs, DB wait sum in µs, DB operation count, then 14 disjoint counts with inclusive upper bounds in ms of 1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000 and infinity. Sum matching buckets before estimating quantiles. Never sum counts across layers.

Indices 0–3 group unknown HTTP, route, queue and API keys respectively. Catalog indices start at 4. Map durations to http.server.request.duration, webframez.route.handler.duration, webframez.queue.job.duration and webframez.api.function.duration, converting to seconds when required. HTTP is process-wide. DB wait covers DBConnection.runQuery and execute inside HTTP only, may overlap and is not CPU time. Errors count terminal failures or observed HTTP 5xx, API errors count thrown/rejected calls. Deployment markers belong in separate deployment history.

## Completion time since 0.3.132

A sample belongs to the half-open UTC interval [slot × 30000, (slot + 1) × 30000) in Unix milliseconds at completion. HTTP and handler share one clock reading. API and queue calls close independently, so a request spanning a boundary may legitimately have its API and HTTP samples in adjacent windows. Durations still use the monotonic clock. DB wait and operation counts are HTTP totals only. API, handler and queue rows have zero in those fields even when their work accesses a database.

A delayed timer preserves the current and most recently completed windows plus one immutable batch in delivery. Concurrent flush requests coalesce. Earlier unsent windows are discarded in constant time. Their number contributes to gaps and their observations to drops. Backward clock movement drops observations older than the current window until the clock catches up. The next accepted batch reports accumulated losses once. These counters describe delivery health across windows, not the exact location of a loss. Treat missing windows and windows with gaps or drops as incomplete for correlation. Do not infer idle time or precise deployment effects across gaps. Older exporters can mix boundary samples silently. Use a separate deployment marker for the upgrade.

## Optional environment attribution

Pass environmentLoad with independent http and sockets booleans and a dedicated per-installation key (64 lowercase hex characters) to the same startCallMetrics call. Both flags default off. After a successful access check call setRequestEnvironment(request, canonicalId) with the original Router request and the loaded 24-digit lowercase hex ID. Never use a request selector. A conflicting binding becomes unassigned. Only custom dispatchers outside Core timing may wrap a registered handler in timeRegisteredApiCall(scope, key, run). Pass the returned connectSocket to a compatible SocketServer as observeTraffic.

Details require an authenticated X-Wfz-Load ACK matching 1- plus the first 16 hex digits of SHA-256 over the ASCII key. The first window and over-budget windows omit details. The first 128 admitted identities per window compete for eight pseudonyms ranked by HTTP + API completions + recipient handoffs. Active peers carry forward. Overflow remains in other. Each visible row has at most one registered API/handler leader with its count and the remaining registered hits. Pseudonyms use the first 24 hex digits of HMAC-SHA256 over the ID using the ASCII key. No extra timers, requests or rows.

## Optional worker outcomes

Use `queueDetails: true` in the same startCallMetrics invocation as v1 on queue:worker. Configure at most 16 static queue.job names, for example `["queue.job:Rebuild"]`. The reserved queue.job:other index 2 covers every other type. The stable worker slot and credential identify the installation. Never register arbitrary job data. The embedded runOnce engine is outside this extension.

After a committed v1 ACK with X-Wfz-Queue equal to 1 the sender can attach jobs to subsequent windows. The first window, missing capability, uncertain persistence, unsupported lifecycle, unsafe counters or insufficient space produce no queue detail. An empty array positively reports no settled work. Base v1 timing remains unchanged. Queue detail takes priority over optional environment detail when both cannot fit the shared 16 KiB envelope. No extra timer, queue, storage or retry. At most 17 rows of 41 bounded integers per window. Each detail value is below 2^46 for exact addition across up to 80 source windows.

The existing start hook supplies the monotonic start. A worker-local callback records one attempt after its outcome write completes, including failure handling. A handoff counts as a settled attempt even when the policy restores the retry budget. Exhaustion finalization can complete without entering the handler. A crash before persistence cannot be counted. Existing v1 hooks still close at end/error, which can precede the retry decision. The v1 start map still expires at one hour. The independently owned callback on the running worker slot can retain its original start through that expiry. No lookup by job ID or per-job database operation is added.

Rows contain catalog index, settled attempts, errors, attempts after a failed execution, scheduled retries, terminal failures, recovered failures, handoffs, planned reschedules, total runtime µs, maximum runtime µs, total eligible wait ms, wait sample count, then 14 disjoint runtime and 14 wait buckets using the v1 boundaries. Eligibility starts at the latest of creation, not_before and prior execution end. The endpoint is the worker's timestamp on its atomic claim. Omit invalid, negative or ambiguous waits, including stale running claims and retries without a due date. Use the actual wait count as denominator.

For a dedicated queue process set both `queueDetails: true` and `queueOnly: true` with a queue-only catalog. This skips HTTP and ApiFunction observers even when jobs invoke local functions. Environment telemetry is incompatible with this option. Default and mixed applications retain the existing observers. The initial window and a legacy collector still use base queue counts only.

## Optional worker pressure

On one console worker per source, add `queuePressure: true` to the existing queueDetails options. The collector must confirm both X-Wfz-Queue and X-Wfz-Pressure with value 1. Old collectors receive unchanged v1 or jobs. The fixed 33 integers share the window and byte limit with jobs. Omitted pressure means missing coverage. No second transport, sampling of CPU, or export of job data.

The first ten fields count skipped, backedOff, coalesced, probeErrors, limited class claims, empty outcomes, recovered leases, reviewRequired events, probeTimeouts and worker capacity blocks. These events can overlap. They exclude attempt, failure and retry totals, which remain in jobs. The next 16 fields hold probe count, duration sum in microseconds and 14 fixed buckets. Combine buckets before calculating a rank. The last seven fields describe sampled capacity, reserved slots, active claims, presence of a depth sample, ready pending jobs, delayed pending jobs and truncation. Zero capacity means no slot sample. These gauges are snapshots taken every 30 seconds. A full slot does not imply a blocked claim.

Enable `queueDepth: true` on one designated worker only, after validating queue_depth. The asynchronous MongoDB sample limits pending entries to 257 and server execution to 200 ms, with one query in flight. At 257 both counts are lower bounds. A missing index or failed read yields no value. No extra reads per job. Wait measures elapsed time since eligibility at claim. DB wait remains part of HTTP only.

Set queueProducer to true only on an environmentLoad API source. After load key negotiation and X-Wfz-Producer 1, the existing batch can include one coalesced event count. No QueueMonitor snapshots or job identifiers are read. A missing field indicates missing coverage. Keep worker queueDetails separate.
