import { lstat } from "node:fs/promises";
import { createConnection, Socket } from "node:net";

const directory = "/run/webframez-http-drain";

/** Local WSM control channel. The runtime verifies the peer PID before requesting status. */
export class HttpDrainControl {
    private timer?: NodeJS.Timeout;
    private socket?: Socket;
    private stopped = false;

    constructor(private readonly query: () => Promise<boolean>, private readonly release: () => void) {}

    start() {
        if (this.timer || this.socket || this.stopped) return;
        this.timer = setTimeout(() => { void this.connect(); }, 250);
        this.timer.unref();
    }

    stop() {
        this.stopped = true;
        clearTimeout(this.timer);
        this.socket?.destroy();
    }

    private async connect() {
        try {
            const path = directory + "/" + process.pid + ".sock";
            const socket = await lstat(path);
            if (!socket.isSocket() || socket.uid !== 0 || socket.gid !== 0 || (socket.mode & 0o7777) !== 0o666) return;
            const parent = await lstat(directory);
            if (!parent.isDirectory() || parent.uid !== 0 || parent.gid !== 0 || (parent.mode & 0o7777) !== 0o755) return;
            if (this.stopped) return;
            this.bind(createConnection(path));
        } catch {
            // Missing or unverifiable channel never acknowledges a stop.
        } finally {
            this.timer = undefined;
            this.start();
        }
    }

    private bind(socket: Socket) {
        this.socket = socket;
        let pending = Buffer.alloc(0);
        const request = Buffer.from("state\n");
        let checking = false;
        socket.setTimeout(5000, () => socket.destroy());
        socket.on("error", () => socket.destroy());
        socket.once("close", () => {
            this.socket = undefined;
            if (!this.stopped) {
                this.release();
                this.start();
            }
        });
        socket.on("data", (chunk: Buffer) => {
            if (checking || pending.length + chunk.length > request.length) return void socket.destroy();
            pending = Buffer.concat([pending, chunk]);
            if (!request.subarray(0, pending.length).equals(pending)) return void socket.destroy();
            if (pending.length !== request.length) return;
            pending = Buffer.alloc(0);
            checking = true;
            void this.query().then(idle => {
                if (!socket.destroyed && !this.stopped) socket.write(idle ? "idle\n" : "busy\n");
                checking = false;
            }).catch(() => socket.destroy());
        });
    }
}
