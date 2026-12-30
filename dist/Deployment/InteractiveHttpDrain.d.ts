/// <reference types="node" />
import type { Server } from "node:http";
import type { WebServerExtension } from "../Http/WebServerExtension";
export interface InteractiveHttpDrainOptions {
    /** Check detached work after closing admission. Only a literal true permits retirement. */
    ready: () => boolean | Promise<boolean>;
}
/** Register before telemetry and socket transports. The per-PID supervisor must
 * withdraw routing before requesting state. A lost session restores the listener
 * until an actual shutdown starts. Client disconnects never finish a handler. */
export declare class InteractiveHttpDrain implements WebServerExtension {
    private readonly options;
    private readonly control;
    private server?;
    private previous?;
    private closed;
    private listenerEnded;
    private stopping;
    private active;
    private untracked;
    private readonly events;
    private readonly unsubscribe;
    private readonly waiters;
    private readonly started;
    private readonly ended;
    constructor(options: InteractiveHttpDrainOptions);
    private get tracked();
    static configured(options: InteractiveHttpDrainOptions): InteractiveHttpDrain | null;
    attach({ server }: {
        server: Server;
    }): void;
    private get busy();
    private notify;
    private inspect;
    private restore;
    /** Stop the control channel without cancelling work or reopening ingress. */
    close(): void;
    /** Local handlers only. WebApplication calls this after transport and listener closure. */
    waitForIdle(): Promise<void>;
}
