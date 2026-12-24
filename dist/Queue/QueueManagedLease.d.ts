/// <reference types="node" />
import type { DocumentCollection } from "../Database/DatabaseAdapter";
interface ManagedLease {
    token: string;
    host: string;
    pid: number;
    expires: Date;
    recovery: "manual" | "retry";
    started: boolean;
}
export declare function managedClaim(jobclass: string, seconds?: number): {
    queue_lease?: undefined;
} | {
    queue_lease: {
        token: `${string}-${string}-${string}-${string}-${string}`;
        host: string;
        pid: number;
        expires: Date;
        recovery: "manual" | "retry";
        started: boolean;
    };
};
/** Inspect one bounded batch. Ownership and expiry are checked again in the write.
 * Never revive an unknown owner on another machine after handler admission. */
export declare function recoverManagedJobs(jobs: DocumentCollection, worker: string, now?: Date): Promise<void>;
/** Used after an operator has verified external effects. A stale review cannot affect a newer attempt. */
export declare function resolveQueueReview(jobs: DocumentCollection, id: unknown, token: string, outcome: "finished" | "failed" | "pending"): Promise<boolean>;
/** A handler cannot extend a lost lease or acknowledge a successor's delivery. */
export declare class QueueManagedLease {
    private jobs;
    private id;
    private seconds;
    private drain;
    private readonly controller;
    private readonly abort;
    private readonly token;
    private expires;
    private timer?;
    private watchdog?;
    private refreshing;
    private closed;
    constructor(jobs: DocumentCollection, id: unknown, lease: ManagedLease, seconds: number, drain: AbortSignal);
    get signal(): AbortSignal;
    get lost(): boolean;
    filter(): {
        _id: unknown;
        status: string;
        "queue_lease.token": string;
        "queue_lease.expires": {
            $gt: Date;
        };
    };
    /** A lost reply can also mean the original terminal write committed.
     * Only the still-running owner may flag the job. Never route an acknowledgement error to handler retries. */
    uncertainOutcome(jobclass: string): Promise<void>;
    private watch;
    private heartbeat;
    close(lost?: boolean): void;
}
export {};
