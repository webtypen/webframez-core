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
exports.InteractiveHttpDrain = void 0;
const WebframezHooks_1 = require("../Hooks/WebframezHooks");
const CoreDeploymentProtocols_1 = require("./CoreDeploymentProtocols");
const HttpDrainControl_1 = require("./HttpDrainControl");
/** Register before telemetry and socket transports. The per-PID supervisor must
 * withdraw routing before requesting state. A lost session restores the listener
 * until an actual shutdown starts. Client disconnects never finish a handler. */
class InteractiveHttpDrain {
    constructor(options) {
        this.options = options;
        this.control = new HttpDrainControl_1.HttpDrainControl(() => this.inspect(), () => this.restore());
        this.closed = false;
        this.listenerEnded = false;
        this.stopping = false;
        this.active = 0;
        this.untracked = false;
        this.events = new Set();
        this.unsubscribe = [];
        this.waiters = new Set();
        this.started = ({ context }) => {
            if (this.events.size >= 16384 || !context.operationId || this.events.has(context.operationId)) {
                this.untracked = true;
                return;
            }
            this.events.add(context.operationId);
        };
        this.ended = ({ context }) => {
            if (!this.events.delete(context.operationId))
                this.untracked = true;
            this.notify();
        };
        if (typeof (options === null || options === void 0 ? void 0 : options.ready) !== "function")
            throw new Error("HTTP drain requires a detached-work readiness check.");
        // Start must be recorded before any asynchronous observer can yield.
        if (WebframezHooks_1.WebframezHooks.hasListeners("socket.event.start"))
            this.untracked = true;
        this.unsubscribe.push(WebframezHooks_1.WebframezHooks.on("socket.event.start", this.started), WebframezHooks_1.WebframezHooks.on("socket.event.end", this.ended), WebframezHooks_1.WebframezHooks.on("socket.event.error", this.ended));
    }
    get tracked() {
        return !this.untracked && WebframezHooks_1.WebframezHooks.hasListeners("socket.event.start", this.started)
            && WebframezHooks_1.WebframezHooks.hasListeners("socket.event.end", this.ended)
            && WebframezHooks_1.WebframezHooks.hasListeners("socket.event.error", this.ended);
    }
    static configured(options) {
        const mode = process.env.WEBFRAMEZ_HTTP_DRAIN;
        if (mode === undefined)
            return null;
        if (mode !== CoreDeploymentProtocols_1.CoreDeploymentProtocols.httpDrain || process.platform !== "linux")
            throw new Error("Unsupported HTTP drain protocol");
        return new InteractiveHttpDrain(options);
    }
    attach({ server }) {
        const listeners = server.rawListeners("request");
        if (this.server || this.stopping || server.listening || listeners.length !== 1 || listeners[0] !== server.listeners("request")[0]) {
            throw new Error("HTTP drain requires one Core request handler before transport extensions and listen.");
        }
        const handler = listeners[0];
        this.server = server;
        server.removeListener("request", handler);
        server.on("request", (req, res) => {
            this.active++;
            let result;
            try {
                result = handler.call(server, req, res);
                if (typeof (result === null || result === void 0 ? void 0 : result.then) !== "function")
                    this.untracked = true;
            }
            catch (error) {
                this.untracked = true;
                this.active--;
                this.notify();
                throw error;
            }
            return Promise.resolve(result).finally(() => {
                this.active--;
                this.notify();
            });
        });
        server.on("listening", () => { this.listenerEnded = false; });
        server.on("close", () => {
            this.listenerEnded = true;
            this.notify();
        });
        this.control.start();
    }
    get busy() {
        return this.active !== 0 || this.events.size !== 0;
    }
    notify() {
        if (!this.stopping || this.busy || this.server && (!this.listenerEnded || this.server.listening))
            return;
        if (this.unsubscribe.length && !this.tracked)
            this.untracked = true;
        for (const remove of this.unsubscribe.splice(0))
            remove();
        for (const wake of this.waiters)
            wake();
        this.waiters.clear();
    }
    inspect() {
        return __awaiter(this, void 0, void 0, function* () {
            const server = this.server;
            if (!server || this.stopping || !this.tracked)
                return false;
            if (!this.previous) {
                const address = server.address();
                if (!server.listening || !address || typeof address === "string")
                    return false;
                this.previous = address;
                server.close(error => {
                    if (this.previous === address && !error)
                        this.closed = true;
                });
            }
            const address = this.previous;
            if (!this.closed || server.listening || this.busy)
                return false;
            // A stale answer cannot acknowledge another session after abort/reopen.
            return (yield this.options.ready()) === true && this.previous === address && this.closed
                && !server.listening && !this.stopping && this.tracked && !this.busy;
        });
    }
    restore() {
        const address = this.previous;
        this.previous = undefined;
        this.closed = false;
        if (address && !this.stopping && this.server && !this.server.listening) {
            this.server.listen(address.port, address.address);
        }
    }
    /** Stop the control channel without cancelling work or reopening ingress. */
    close() {
        this.stopping = true;
        this.control.stop();
        this.notify();
    }
    /** Local handlers only. WebApplication calls this after transport and listener closure. */
    waitForIdle() {
        return __awaiter(this, void 0, void 0, function* () {
            if (!this.stopping || this.server && (!this.listenerEnded || this.server.listening)) {
                throw new Error("Close transports before waiting for HTTP drain.");
            }
            if (this.busy)
                yield new Promise(resolve => this.waiters.add(resolve));
            if (this.untracked)
                throw new Error("Incomplete HTTP or socket handler evidence.");
        });
    }
}
exports.InteractiveHttpDrain = InteractiveHttpDrain;
