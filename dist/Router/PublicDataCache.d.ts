/**
 * Bounded, process-local cache for explicitly public data. Include tenant, locale
 * and every other variant in the key. Never store authenticated or mutable models.
 */
export declare class PublicDataCache {
    private readonly capacity;
    private readonly entries;
    constructor(capacity?: number);
    get<T>(key: string, options: {
        ttlMs: number;
        tags?: readonly string[];
    }, load: () => T | Promise<T>): Promise<T>;
    delete(key: string): boolean;
    invalidateTag(tag: string): number;
    clear(): void;
}
