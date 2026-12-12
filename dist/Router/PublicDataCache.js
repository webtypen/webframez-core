"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PublicDataCache = void 0;
/**
 * Bounded, process-local cache for explicitly public data. Include tenant, locale
 * and every other variant in the key. Never store authenticated or mutable models.
 */
class PublicDataCache {
    constructor(capacity = 128) {
        this.capacity = capacity;
        this.entries = new Map();
        if (!Number.isSafeInteger(capacity) || capacity < 1)
            throw new RangeError("Invalid cache capacity.");
    }
    get(key, options, load) {
        if (!Number.isSafeInteger(options.ttlMs) || options.ttlMs < 1)
            throw new RangeError("Invalid cache TTL.");
        const existing = this.entries.get(key);
        if (existing) {
            this.entries.delete(key);
            if (existing.expires > Date.now()) {
                this.entries.set(key, existing);
                return existing.value;
            }
        }
        if (this.entries.size >= this.capacity)
            this.entries.delete(this.entries.keys().next().value);
        const value = Promise.resolve().then(load);
        const entry = { value, expires: Date.now() + options.ttlMs, tags: new Set(options.tags) };
        this.entries.set(key, entry);
        value.catch(() => {
            if (this.entries.get(key) === entry)
                this.entries.delete(key);
        });
        return value;
    }
    delete(key) {
        return this.entries.delete(key);
    }
    invalidateTag(tag) {
        let removed = 0;
        for (const [key, entry] of this.entries) {
            if (entry.tags.has(tag) && this.entries.delete(key))
                removed++;
        }
        return removed;
    }
    clear() {
        this.entries.clear();
    }
}
exports.PublicDataCache = PublicDataCache;
