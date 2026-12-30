import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebframezHooks, type WebframezLifecycleEvent } from "../Hooks/WebframezHooks";
import type { WebServerExtension } from "../Http/WebServerExtension";
import { CoreDeploymentProtocols } from "./CoreDeploymentProtocols";
import { HttpDrainControl } from "./HttpDrainControl";

export interface InteractiveHttpDrainOptions {
    /** Check detached work after closing admission. Only a literal true permits retirement. */
    ready: () => boolean | Promise<boolean>;
}

/** Register before telemetry and socket transports. The per-PID supervisor must
 * withdraw routing before requesting state. A lost session restores the listener
 * until an actual shutdown starts. Client disconnects never finish a handler. */
export class InteractiveHttpDrain implements WebServerExtension {
    private readonly control = new HttpDrainControl(() => this.inspect(), () => this.restore());
    private server?: Server;
    private previous?: AddressInfo;
    private closed = false;
    private listenerEnded = false;
    private stopping = false;
    private active = 0;
    private untracked = false;
    private readonly events = new Set<string>();
    private readonly unsubscribe: Array<() => void> = [];
    private readonly waiters = new Set<() => void>();

    private readonly started = ({ context }: WebframezLifecycleEvent) => {
        if (this.events.size >= 16384 || !context.operationId || this.events.has(context.operationId)) {
            this.untracked = true;
            return;
        }
        this.events.add(context.operationId);
    };
    private readonly ended = ({ context }: WebframezLifecycleEvent) => {
        if (!this.events.delete(context.operationId)) this.untracked = true;
        this.notify();
    };

    constructor(private readonly options: InteractiveHttpDrainOptions) {
        if (typeof options?.ready !== "function") throw new Error("HTTP drain requires a detached-work readiness check.");
        // Start must be recorded before any asynchronous observer can yield.
        if (WebframezHooks.hasListeners("socket.event.start")) this.untracked = true;
        this.unsubscribe.push(WebframezHooks.on("socket.event.start", this.started),
            WebframezHooks.on("socket.event.end", this.ended), WebframezHooks.on("socket.event.error", this.ended));
    }

    private get tracked() {
        return !this.untracked && WebframezHooks.hasListeners("socket.event.start", this.started)
            && WebframezHooks.hasListeners("socket.event.end", this.ended)
            && WebframezHooks.hasListeners("socket.event.error", this.ended);
    }

    static configured(options: InteractiveHttpDrainOptions) {
        const mode = process.env.WEBFRAMEZ_HTTP_DRAIN;
        if (mode === undefined) return null;
        if (mode !== CoreDeploymentProtocols.httpDrain || process.platform !== "linux") throw new Error("Unsupported HTTP drain protocol");
        return new InteractiveHttpDrain(options);
    }

    attach({ server }: { server: Server }) {
        const listeners = server.rawListeners("request");
        if (this.server || this.stopping || server.listening || listeners.length !== 1 || listeners[0] !== server.listeners("request")[0]) {
            throw new Error("HTTP drain requires one Core request handler before transport extensions and listen.");
        }
        const handler = listeners[0] as (req: IncomingMessage, res: ServerResponse) => Promise<unknown>;
        this.server = server;
        server.removeListener("request", handler);
        server.on("request", (req: IncomingMessage, res: ServerResponse) => {
            this.active++;
            let result;
            try {
                result = handler.call(server, req, res);
                if (typeof result?.then !== "function") this.untracked = true;
            } catch (error) {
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

    private get busy() {
        return this.active !== 0 || this.events.size !== 0;
    }

    private notify() {
        if (!this.stopping || this.busy || this.server && (!this.listenerEnded || this.server.listening)) return;
        if (this.unsubscribe.length && !this.tracked) this.untracked = true;
        for (const remove of this.unsubscribe.splice(0)) remove();
        for (const wake of this.waiters) wake();
        this.waiters.clear();
    }

    private async inspect() {
        const server = this.server;
        if (!server || this.stopping || !this.tracked) return false;
        if (!this.previous) {
            const address = server.address();
            if (!server.listening || !address || typeof address === "string") return false;
            this.previous = address;
            server.close(error => {
                if (this.previous === address && !error) this.closed = true;
            });
        }
        const address = this.previous;
        if (!this.closed || server.listening || this.busy) return false;
        // A stale answer cannot acknowledge another session after abort/reopen.
        return await this.options.ready() === true && this.previous === address && this.closed
            && !server.listening && !this.stopping && this.tracked && !this.busy;
    }

    private restore() {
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
    async waitForIdle() {
        if (!this.stopping || this.server && (!this.listenerEnded || this.server.listening)) {
            throw new Error("Close transports before waiting for HTTP drain.");
        }
        if (this.busy) await new Promise<void>(resolve => this.waiters.add(resolve));
        if (this.untracked) throw new Error("Incomplete HTTP or socket handler evidence.");
    }
}
