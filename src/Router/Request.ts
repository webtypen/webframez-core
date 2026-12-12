import type { AuthContext } from "../Auth/ModelAuth";
import { IncomingMessage, ServerResponse } from "http";

const values = new WeakMap<Request, Map<string, Promise<unknown>>>();
const controllers = new WeakMap<Request, AbortController>();

function controllerFor(request: Request) {
    let controller = controllers.get(request);
    if (!controller) controllers.set(request, controller = new AbortController());
    return controller;
}

/** IncomingMessage.close can indicate a completed upload. Only premature response close cancels work. */
export function bindRequestSignal(request: Request, response: ServerResponse) {
    const cleanup = () => {
        response.off("finish", cleanup);
        response.off("close", close);
        request.message?.off("aborted", close);
    };
    const close = () => {
        cleanup();
        if (!response.writableFinished) controllerFor(request).abort();
    };

    response.once("finish", cleanup);
    response.once("close", close);
    request.message?.once("aborted", close);
    if (response.destroyed || request.message?.aborted) close();
}

export class Request {
    [key: string]: any;
    auth?: AuthContext | null;
    method: string = "GET";
    url: string = "";
    headers: any = {};
    rawHeaders: any = {};
    body: any = null;
    bodyPlain: any = null;
    query: any = {};
    queryRaw: any = "";
    params: any = {};
    routeDomainMatch: string | null = null;
    routeDomainWildcard: string | null = null;
    files: any = {};
    socket: any = undefined;
    message: IncomingMessage | null = null;
    skipOptionsForward: boolean = false;

    get signal(): AbortSignal {
        return controllerFor(this).signal;
    }

    /** Share an in-flight read and its result only within this request. */
    memo<T>(key: string, load: () => T | Promise<T>): Promise<T> {
        const currentCache = values.get(this);
        const cache = currentCache ?? new Map<string, Promise<unknown>>();
        if (!currentCache) values.set(this, cache);
        const current = cache.get(key);
        if (current) return current as Promise<T>;

        const value = Promise.resolve().then(() => {
            controllers.get(this)?.signal.throwIfAborted();
            return load();
        });
        cache.set(key, value);
        value.catch(() => {
            if (cache.get(key) === value) cache.delete(key);
        });
        return value;
    }

    forget(key?: string) {
        const cache = values.get(this);
        if (key === undefined) cache?.clear();
        else cache?.delete(key);
    }

    /**
     * Prevent the options request from getting an automatic 200 status code
     * @param status
     * @returns Response
     */
    setSkipOptionsForward(status: boolean) {
        this.skipOptionsForward = status;
        return this;
    }
}
