/// <reference types="node" />
/// <reference types="node" />
import type { AuthContext } from "../Auth/ModelAuth";
import { IncomingMessage, ServerResponse } from "http";
/** IncomingMessage.close can indicate a completed upload. Only premature response close cancels work. */
export declare function bindRequestSignal(request: Request, response: ServerResponse): void;
export declare class Request {
    [key: string]: any;
    auth?: AuthContext | null;
    method: string;
    url: string;
    headers: any;
    rawHeaders: any;
    body: any;
    bodyPlain: any;
    query: any;
    queryRaw: any;
    params: any;
    routeDomainMatch: string | null;
    routeDomainWildcard: string | null;
    files: any;
    socket: any;
    message: IncomingMessage | null;
    skipOptionsForward: boolean;
    get signal(): AbortSignal;
    /** Share an in-flight read and its result only within this request. */
    memo<T>(key: string, load: () => T | Promise<T>): Promise<T>;
    forget(key?: string): void;
    /**
     * Prevent the options request from getting an automatic 200 status code
     * @param status
     * @returns Response
     */
    setSkipOptionsForward(status: boolean): this;
}
