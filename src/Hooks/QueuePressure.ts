export type PressureEvent = "skipped" | "backedOff" | "coalesced" | "probeErrors" | "limited" | "empty"
    | "recovered" | "reviewRequired" | "probeTimeouts" | "blocked" | "probe" | "slots" | "depth";

type Sink = (event: PressureEvent, value?: number, extra?: number, more?: number) => void;

let sink: Sink | undefined;
let sampleDepth = false;

export function observePressure(next?: Sink, depth = false) {
    sink = next;
    sampleDepth = depth;
}

export function pressure(event: PressureEvent, value?: number, extra?: number, more?: number) {
    sink?.(event, value, extra, more);
}

// A single designated process per installation. Never fall back to a scan.
// Limit both work and result size, never request a job or its arguments.
export function monitorPool(capacity: number, reserved: number, active: () => number, collection: () => any) {
    const target = sink;
    if (!target) return;
    let stopped = false, busy = false;

    const tick = async () => {
        if (stopped || target !== sink) return;
        target("slots", capacity, reserved, active());
        if (!sampleDepth || busy) return;
        busy = true;
        try {
            const rows = await collection().aggregate([
                { $match: { status: "pending" } },
                { $limit: 257 },
                { $group: { _id: null, pending: { $sum: 1 },
                    delayed: { $sum: { $cond: [{ $gt: ["$not_before", new Date()] }, 1, 0] } } } },
            ], { hint: "queue_depth", maxTimeMS: 200, allowDiskUse: false }).toArray();
            if (!stopped && target === sink) target("depth", rows[0]?.pending ?? 0, rows[0]?.delayed ?? 0);
        } catch {
            // Absent sample, including unsupported adapters and missing index.
        } finally {
            busy = false;
        }
    };
    void tick();
    const timer = setInterval(tick, 30000);
    timer.unref();
    return () => {
        stopped = true;
        clearInterval(timer);
    };
}
