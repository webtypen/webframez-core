type Outcome = "finished" | "retry" | "failed" | "recovered" | "handoff" | "rescheduled";
type Eligibility = { wait?: number; previous: string };
type Observer = (operation: string, eligibility: Eligibility) => ((outcome?: Outcome) => void) | undefined;

let observer: Observer | undefined;

export function observeQueueAttempts(next?: Observer) {
    observer = next;
}

function time(value: unknown) {
    return value instanceof Date ? value.getTime() : typeof value === "string" && /Z$/.test(value) ? Date.parse(value) : NaN;
}

// Called after the atomic claim, with the current execution already prepended.
// Refuse to infer eligibility for reclaimed work or a missing retry deadline.
export function eligibility(job: any): Eligibility {
    const prior = job.executions?.[1];
    const previous = prior?.status || (job.attempts_made > 1 ? "unknown" : "initial");
    const claimed = time(job.started_at);
    const created = time(job.created_at);
    const due = job.not_before == null ? created : time(job.not_before);
    if (previous !== "initial" && (!["failed", "finished", "handed_off"].includes(previous) || job.not_before == null))
        return { previous };
    const ready = Math.max(created, due, prior ? time(prior.ended_at) : created);
    const wait = claimed - ready;
    return { previous, wait: Number.isSafeInteger(wait) && wait >= 0 ? wait : undefined };
}

export function bindQueueAttempt(operation: string, job: unknown) {
    if (!observer) return;
    try {
        return observer(operation, eligibility(job));
    } catch {
        return observer(operation, { previous: "unknown" });
    }
}
