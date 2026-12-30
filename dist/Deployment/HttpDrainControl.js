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
exports.HttpDrainControl = void 0;
const promises_1 = require("node:fs/promises");
const node_net_1 = require("node:net");
const directory = "/run/webframez-http-drain";
/** Local WSM control channel. The runtime verifies the peer PID before requesting status. */
class HttpDrainControl {
    constructor(query, release) {
        this.query = query;
        this.release = release;
        this.stopped = false;
    }
    start() {
        if (this.timer || this.socket || this.stopped)
            return;
        this.timer = setTimeout(() => { void this.connect(); }, 250);
        this.timer.unref();
    }
    stop() {
        var _a;
        this.stopped = true;
        clearTimeout(this.timer);
        (_a = this.socket) === null || _a === void 0 ? void 0 : _a.destroy();
    }
    connect() {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                const path = directory + "/" + process.pid + ".sock";
                const socket = yield (0, promises_1.lstat)(path);
                if (!socket.isSocket() || socket.uid !== 0 || socket.gid !== 0 || (socket.mode & 0o7777) !== 0o666)
                    return;
                const parent = yield (0, promises_1.lstat)(directory);
                if (!parent.isDirectory() || parent.uid !== 0 || parent.gid !== 0 || (parent.mode & 0o7777) !== 0o755)
                    return;
                if (this.stopped)
                    return;
                this.bind((0, node_net_1.createConnection)(path));
            }
            catch (_a) {
                // Missing or unverifiable channel never acknowledges a stop.
            }
            finally {
                this.timer = undefined;
                this.start();
            }
        });
    }
    bind(socket) {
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
        socket.on("data", (chunk) => {
            if (checking || pending.length + chunk.length > request.length)
                return void socket.destroy();
            pending = Buffer.concat([pending, chunk]);
            if (!request.subarray(0, pending.length).equals(pending))
                return void socket.destroy();
            if (pending.length !== request.length)
                return;
            pending = Buffer.alloc(0);
            checking = true;
            void this.query().then(idle => {
                if (!socket.destroyed && !this.stopped)
                    socket.write(idle ? "idle\n" : "busy\n");
                checking = false;
            }).catch(() => socket.destroy());
        });
    }
}
exports.HttpDrainControl = HttpDrainControl;
