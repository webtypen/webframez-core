export interface QueueIndex {
    collection: string;
    key: Record<string, number>;
    options: {
        name: string;
        partialFilterExpression?: Record<string, any>;
        unique?: boolean;
        sparse?: boolean;
        expireAfterSeconds?: number;
    };
}
/** Additions for hosts that already index pending jobs, automation keys and job numbers. */
export declare const queuePolicyIndexes: QueueIndex[];
export declare const queueIndexes: QueueIndex[];
/** Refuse unsafe coordination on a driver without the required uniqueness guarantees. */
export declare function verifyQueueIndexes(): Promise<void>;
