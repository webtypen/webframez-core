"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WebframezHooks = void 0;
let operationCounter = 0;
function parseEventName(eventName) {
    const lastDotIndex = eventName.lastIndexOf(".");
    return {
        operation: eventName.substring(0, lastDotIndex),
        phase: eventName.substring(lastDotIndex + 1),
    };
}
function normalizeErrorType(error) {
    if (!error) {
        return null;
    }
    if (error instanceof Error && error.name) {
        return error.name;
    }
    return typeof error;
}
class WebframezHooksFacade {
    constructor() {
        this.handlers = {};
    }
    createOperationId(prefix = "op") {
        operationCounter++;
        return `${prefix}-${Date.now().toString(36)}-${operationCounter.toString(36)}`;
    }
    on(eventName, handler) {
        var _a;
        if (!this.handlers[eventName]) {
            this.handlers[eventName] = new Set();
        }
        (_a = this.handlers[eventName]) === null || _a === void 0 ? void 0 : _a.add(handler);
        return () => this.off(eventName, handler);
    }
    off(eventName, handler) {
        var _a;
        (_a = this.handlers[eventName]) === null || _a === void 0 ? void 0 : _a.delete(handler);
        return this;
    }
    clear(eventName) {
        if (eventName) {
            delete this.handlers[eventName];
            return this;
        }
        this.handlers = {};
        return this;
    }
    hasListeners(eventName, handler) {
        var _a, _b;
        return handler ? ((_a = this.handlers[eventName]) === null || _a === void 0 ? void 0 : _a.has(handler)) === true : (((_b = this.handlers[eventName]) === null || _b === void 0 ? void 0 : _b.size) || 0) > 0;
    }
    emit(eventName, context) {
        return __awaiter(this, void 0, void 0, function* () {
            const pending = this.dispatch(eventName, context);
            if (pending)
                yield pending;
        });
    }
    /** Internal router fast path. Public emit always returns a Promise. */
    dispatch(eventName, context) {
        const handlers = this.handlers[eventName];
        if (!handlers || handlers.size < 1) {
            return;
        }
        const parsed = parseEventName(eventName);
        const attributes = Object.assign({}, (context.attributes || {}));
        if (context.error && attributes["error.type"] === undefined) {
            attributes["error.type"] = normalizeErrorType(context.error);
        }
        const event = {
            type: eventName,
            context: Object.assign(Object.assign({}, context), { operation: parsed.operation, phase: parsed.phase, timestamp: context.timestamp || new Date(), attributes }),
        };
        // Snapshot membership so callbacks may safely subscribe or unsubscribe.
        const snapshot = Array.from(handlers);
        for (let index = 0; index < snapshot.length; index++) {
            try {
                const handler = snapshot[index];
                const result = handler(event);
                if (result && typeof result.then === "function") {
                    return this.resume(result, snapshot, index + 1, event);
                }
            }
            catch (error) {
                console.error("[webframez:hooks] Handler failed:", error);
            }
        }
    }
    resume(pending, handlers, index, event) {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                yield pending;
            }
            catch (error) {
                console.error("[webframez:hooks] Handler failed:", error);
            }
            for (; index < handlers.length; index++) {
                try {
                    const handler = handlers[index];
                    const result = handler(event);
                    if (result && typeof result.then === "function")
                        yield result;
                }
                catch (error) {
                    console.error("[webframez:hooks] Handler failed:", error);
                }
            }
        });
    }
}
exports.WebframezHooks = new WebframezHooksFacade();
