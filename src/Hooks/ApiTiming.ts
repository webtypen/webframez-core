import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";

type Observer = (key: string, milliseconds: number, failed: boolean) => void;

let calls: AsyncLocalStorage<{ key: string; refined: boolean }> | undefined;
let observer: Observer | undefined;

export function observeApiCalls(next?: Observer) {
    calls?.disable();
    calls = next ? new AsyncLocalStorage() : undefined;
    observer = next;
}

/** Supply only a server-resolved registry key. Never a request argument. */
export function refineApiCall(registeredKey: string) {
    const current = calls?.getStore();
    if (!current || current.refined || typeof registeredKey !== "string" || registeredKey.length > 96) return;
    current.key += "." + registeredKey;
    current.refined = true;
}

// HTTP, MCP and local agent dispatchers all enter this boundary with explicit
// registration metadata. Inherited activity context is never measured again.
export function timeApiCall<T>(scope: string, name: string, run: () => T): T {
    const record = observer;
    if (!record || !calls) return run();

    const call = { key: scope + "." + name, refined: false };

    const start = performance.now();
    const finish = (failed: boolean) => {
        if (observer === record) record(call.key, performance.now() - start, failed);
    };

    try {
        const result = calls.run(call, run);
        if (result instanceof Promise) {
            result.then(() => finish(false), () => finish(true));
        } else {
            finish(false);
        }
        return result;
    } catch (error) {
        finish(true);
        throw error;
    }
}
