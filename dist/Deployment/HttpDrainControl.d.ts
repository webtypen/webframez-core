/** Local WSM control channel. The runtime verifies the peer PID before requesting status. */
export declare class HttpDrainControl {
    private readonly query;
    private readonly release;
    private timer?;
    private socket?;
    private stopped;
    constructor(query: () => Promise<boolean>, release: () => void);
    start(): void;
    stop(): void;
    private connect;
    private bind;
}
