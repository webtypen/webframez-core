type Observer = (key: string, milliseconds: number, failed: boolean) => void;
export declare function observeApiCalls(next?: Observer): void;
/** Supply only a server-resolved registry key. Never a request argument. */
export declare function refineApiCall(registeredKey: string): void;
export declare function timeApiCall<T>(scope: string, name: string, run: () => T): T;
export {};
