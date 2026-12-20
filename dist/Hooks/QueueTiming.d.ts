type Outcome = "finished" | "retry" | "failed" | "recovered" | "handoff" | "rescheduled";
type Eligibility = {
    wait?: number;
    previous: string;
};
type Observer = (operation: string, eligibility: Eligibility) => ((outcome?: Outcome) => void) | undefined;
export declare function observeQueueAttempts(next?: Observer): void;
export declare function eligibility(job: any): Eligibility;
export declare function bindQueueAttempt(operation: string, job: unknown): ((outcome?: Outcome | undefined) => void) | undefined;
export {};
