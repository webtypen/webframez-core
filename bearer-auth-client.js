/** Browser/native entry point. The legacy adapter keeps its original ambiguous-failure contract. */
function adapter(options, originalFetch, recovery) {
    const pending = new Map();
    const update = state => recovery?.state(state);
    const interrupted = reason => ({ reason });
    const pause = reason => {
        update(reason);
        const code = reason === "recovering" ? "auth_unavailable" : "auth_recovery_required";
        return new Response(JSON.stringify({ status: "error", code }), {
            status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
    };
    const signal = () => typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(15000) : undefined;
    const perform = async (configuration, failed) => {
        const { key, refreshUrl } = configuration;
        const current = await options.load(key);
        if (!current) return null;
        if (current.refresh_pending) return interrupted("reauthenticate");
        if (current.auth_token !== failed.auth_token) return current;
        if (recovery) {
            if (typeof navigator !== "undefined" && navigator.onLine === false) return interrupted("recovering");
            if (configuration.probeUrl) {
                try {
                    const response = await originalFetch(configuration.probeUrl, {
                        method: "GET", credentials: "omit", cache: "no-store", redirect: "error", signal: signal(),
                    });
                    if (!response.ok) return interrupted("recovering");
                } catch { return interrupted("recovering"); }
            }
            // If a tab disappears mid-exchange, no other tab may replay a possibly consumed token.
            const latest = await options.load(key);
            if (!latest || latest.refresh_token !== current.refresh_token) return latest;
            await options.save(key, { ...current, refresh_token: "", refresh_pending: true });
        }
        let response, pair;
        try {
            response = await originalFetch(refreshUrl, {
                method: "POST", credentials: "omit", redirect: "error", signal: signal(),
                headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: current.refresh_token }),
            });
            pair = await response.json();
        } catch { /* The exchange may already have committed. */ }
        const latest = await options.load(key);
        if (!latest || (recovery ? !latest.refresh_pending || latest.auth_token !== current.auth_token
            : latest.refresh_token !== current.refresh_token)) return latest;
        if (response?.ok && pair?.status === "success" && typeof pair.auth_token === "string" && pair.auth_token
            && typeof pair.refresh_token === "string" && pair.refresh_token
            && Number.isFinite(pair.auth_expires_at) && Number.isFinite(pair.refresh_expires_at)) {
            await options.save(key, pair);
            update("ready");
            return pair;
        }
        if (recovery && response?.status === 503 && pair?.code === "auth_unavailable" && pair.refresh_consumed === false) {
            await options.save(key, current);
            return interrupted("recovering");
        }
        if (recovery && response?.status !== 401) return interrupted("reauthenticate");
        await options.clear?.(key);
        update("expired");
        return null;
    };
    const refresh = async (configuration, failed) => {
        const key = configuration.key;
        if (!pending.has(key)) {
            const work = () => perform(configuration, failed);
            const task = recovery?.session?.synchronizeTabs !== false && typeof navigator !== "undefined" && navigator.locks
                ? navigator.locks.request("webframez-bearer:" + key, work) : work();
            pending.set(key, task.finally(() => pending.delete(key)));
        }
        const result = await pending.get(key);
        if (result?.refresh_pending) return interrupted("reauthenticate");
        // A request from a previous login must never run with another user's credentials.
        if (recovery && result?.auth_token && failed.auth_token.includes(".")
            && failed.auth_token.split(".")[0] !== result.auth_token.split(".")[0]) return interrupted("recovering");
        return result;
    };
    const check = (url, configuration) => {
        for (const endpoint of [configuration.refreshUrl, configuration.probeUrl]) {
            if (endpoint && new URL(endpoint).origin !== url.origin) throw new Error("Bearer refresh must use the request origin.");
        }
    };
    const fetch = async (input, init, requestFetch = originalFetch) => {
        let url;
        try { url = new URL(typeof Request !== "undefined" && input instanceof Request ? input.url : String(input), globalThis.location?.href); }
        catch { return requestFetch(input, init); }
        const configuration = options.configuration(url);
        if (!configuration) return requestFetch(input, init);
        check(url, configuration);
        let session = await options.load(configuration.key);
        if (!session || url.href === configuration.refreshUrl) return requestFetch(input, init);
        const automatic = recovery?.session?.autoRefresh !== false;
        if (session.refresh_pending || (automatic && session.auth_expires_at <= Date.now() + 30000)) {
            const renewed = await refresh(configuration, session);
            if (renewed?.reason) return pause(renewed.reason);
            if (recovery && !renewed) return new Response(JSON.stringify({ status: "error", code: "unauthorized" }), {
                status: 401, headers: { "Content-Type": "application/json" },
            });
            session = renewed || session;
        }
        const headers = new Headers(init?.headers || (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined));
        headers.set("Authorization", "Bearer " + session.auth_token);
        const retryInput = typeof Request !== "undefined" && input instanceof Request ? input.clone() : input;
        const response = await requestFetch(input, { ...init, headers, credentials: "omit", redirect: "error" });
        if (response.status !== 401 || !automatic) {
            if (response.ok) update("ready");
            return response;
        }
        const failure = await response.clone().json().catch(() => null);
        if (failure?.code !== "unauthorized") return response;
        const renewed = await refresh(configuration, session);
        if (renewed?.reason) return pause(renewed.reason);
        if (!renewed) return response;
        headers.set("Authorization", "Bearer " + renewed.auth_token);
        return requestFetch(retryInput, { ...init, headers, credentials: "omit", redirect: "error" });
    };
    return { fetch, refresh };
}

exports.createBearerAuthFetch = function createBearerAuthFetch(options, originalFetch = globalThis.fetch.bind(globalThis)) {
    return adapter(options, originalFetch).fetch;
};

/** One instance per API and session key. Subscribers can use React.useSyncExternalStore. */
exports.createAuthClient = function createAuthClient(options, originalFetch = globalThis.fetch.bind(globalThis)) {
    const endpoint = new URL(options.endpoint.replace(/\/+$/, "") + "/", globalThis.location?.href);
    if (options.transport !== "bearer" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
        throw new Error("Expected a bearer auth endpoint.");
    }
    const key = options.key || endpoint.href;
    const refreshUrl = new URL("refresh", endpoint).href;
    const probeUrl = options.probeUrl && new URL(options.probeUrl, endpoint).href;
    if (probeUrl && new URL(probeUrl).origin !== endpoint.origin) throw new Error("Invalid auth probe origin.");
    const configuration = { key, refreshUrl, probeUrl };
    const listeners = new Set();
    let snapshot = "idle";
    const state = value => {
        if (snapshot === value) return;
        snapshot = value;
        for (const listener of listeners) listener();
        if (value === "expired") options.onSessionExpired?.();
    };
    const { fetch, refresh } = adapter({
        configuration: url => url.origin === endpoint.origin && !url.username && !url.password
            && (options.matches ? options.matches(url) : url.pathname.startsWith("/api/")) ? configuration : null,
        load: name => options.storage.load(name),
        save: (name, value) => options.storage.save(name, value),
        clear: name => options.storage.clear(name),
    }, originalFetch, { state, session: options.session });
    const recover = async () => {
        const current = await options.storage.load(key);
        if (!current) return state("idle");
        if (!current.refresh_pending && (options.session?.autoRefresh === false || current.auth_expires_at > Date.now() + 30000)) return state("ready");
        const result = await refresh(configuration, current);
        state(result?.reason || (result ? "ready" : "expired"));
    };
    const wake = () => {
        if (globalThis.document?.visibilityState === "hidden" || options.isActive?.() === false) return;
        void recover().catch(() => state("recovering"));
    };
    const events = [];
    if (options.session?.recoverOnFocus) events.push([globalThis.window, "focus"], [globalThis.window, "pageshow"], [globalThis.document, "visibilitychange"]);
    if (options.session?.recoverOnReconnect) events.push([globalThis.window, "online"]);
    for (const [target, event] of events) target?.addEventListener?.(event, wake);
    return {
        fetch, recover, getSnapshot: () => snapshot,
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        dispose() {
            for (const [target, event] of events) target?.removeEventListener?.(event, wake);
            listeners.clear();
        },
    };
};
