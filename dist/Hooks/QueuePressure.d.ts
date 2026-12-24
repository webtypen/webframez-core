export type PressureEvent = "skipped" | "backedOff" | "coalesced" | "probeErrors" | "limited" | "empty" | "recovered" | "reviewRequired" | "probeTimeouts" | "blocked" | "probe" | "slots" | "depth";
type Sink = (event: PressureEvent, value?: number, extra?: number, more?: number) => void;
export declare function observePressure(next?: Sink, depth?: boolean): void;
export declare function pressure(event: PressureEvent, value?: number, extra?: number, more?: number): void;
export declare function monitorPool(capacity: number, reserved: number, active: () => number, collection: () => any): (() => void) | undefined;
export {};
