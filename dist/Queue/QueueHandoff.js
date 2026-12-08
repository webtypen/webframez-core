"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.QueueHandoff = void 0;
/** Durable audit trail on queue_jobs. Written with the claim/result, never instead of them. */
class QueueHandoff {
    static resume(history = [], owner, now) {
        return history.map((entry, index) => index === history.length - 1 && !entry.to
            ? Object.assign(Object.assign({}, entry), { to: owner, resumed_at: now }) : entry);
    }
    static release(history = [], owner, now) {
        return [...history, { sequence: history.length + 1, from: owner, to: null, requested_at: now, resumed_at: null }];
    }
}
exports.QueueHandoff = QueueHandoff;
