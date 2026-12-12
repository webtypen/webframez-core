type Entry = {
    value: Promise<unknown>;
    expires: number;
    tags: Set<string>;
};

/**
 * Bounded, process-local cache for explicitly public data. Include tenant, locale
 * and every other variant in the key. Never store authenticated or mutable models.
 */
export class PublicDataCache {
    private readonly entries = new Map<string, Entry>();

    constructor(private readonly capacity = 128) {
        if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError("Invalid cache capacity.");
    }

    get<T>(key: string, options: { ttlMs: number; tags?: readonly string[] }, load: () => T | Promise<T>): Promise<T> {
        if (!Number.isSafeInteger(options.ttlMs) || options.ttlMs < 1) throw new RangeError("Invalid cache TTL.");
        const existing = this.entries.get(key);
        if (existing) {
            this.entries.delete(key);
            if (existing.expires > Date.now()) {
                this.entries.set(key, existing);
                return existing.value as Promise<T>;
            }
        }

        if (this.entries.size >= this.capacity) this.entries.delete(this.entries.keys().next().value);
        const value = Promise.resolve().then(load);
        const entry = { value, expires: Date.now() + options.ttlMs, tags: new Set(options.tags) };
        this.entries.set(key, entry);
        value.catch(() => {
            if (this.entries.get(key) === entry) this.entries.delete(key);
        });
        return value;
    }

    delete(key: string) {
        return this.entries.delete(key);
    }

    invalidateTag(tag: string) {
        let removed = 0;
        for (const [key, entry] of this.entries) {
            if (entry.tags.has(tag) && this.entries.delete(key)) removed++;
        }
        return removed;
    }

    clear() {
        this.entries.clear();
    }
}
