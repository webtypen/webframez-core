import { type LoadOptions, type SocketSample } from "./Hooks/EnvironmentLoad";
export { setRequestEnvironment } from "./Hooks/RequestTiming";
export { refineApiCall, timeApiCall as timeRegisteredApiCall } from "./Hooks/ApiTiming";
export declare const upperMs: readonly [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, number];
export interface CallMetricsOptions {
    enabled?: boolean;
    environmentLoad?: LoadOptions;
    queueDetails?: boolean;
    queuePressure?: boolean;
    queueProducer?: boolean;
    queueDepth?: boolean;
    queueOnly?: boolean;
    existingCallMetricsEnabled?: boolean;
    endpoint: string;
    token: string;
    catalog: readonly string[];
    revision: number;
}
export declare const queueDetailsVersion = 1;
export declare const queuePressureVersion = 1;
export declare function startCallMetrics(options: CallMetricsOptions): {
    flush: () => Promise<void>;
    connectSocket: ((identity: string) => (kind: SocketSample, value?: number, bytes?: number) => void) | undefined;
    stop(): void;
} | undefined;
