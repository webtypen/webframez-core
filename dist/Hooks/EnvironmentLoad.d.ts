export type LoadOptions = {
    key: string;
    http?: boolean;
    sockets?: boolean;
};
export type SocketSample = "open" | "close" | "flush" | "blocked" | "drop" | "busy";
export declare function validScope(scope: unknown): scope is string;
/** Fixed working set. Raw registry keys live only in memory. */
export declare class EnvironmentLoad {
    private rows;
    private hits;
    private other;
    private unknown;
    constructor(previous?: EnvironmentLoad);
    private row;
    request(scope: string | undefined, api: boolean, us: number, failed: boolean): void;
    /** Bound drilldown to admitted environments and static catalog indices. */
    hit(scope: string, index: number): void;
    private leader;
    socket(scope: string, kind: SocketSample, value: number, bytes: number): string;
    encode(key: string, mask: number): {
        mask: number;
        top: [string, number[], number[] | null][];
        other: number[];
        unknown: number[];
    };
}
