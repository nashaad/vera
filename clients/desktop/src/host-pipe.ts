import { createConnection, type Socket } from "node:net";

import type { DesktopEvent } from "../../ui/src/protocol/bridge.ts";

const MAX_FRAME_BYTES = 1_048_576;
const EXCHANGE_TIMEOUT_MS = 10_000;

function isOptionalWorkRequest(text: string): boolean {
    try {
        const request = JSON.parse(text) as { readonly type?: unknown } | null;
        return request?.type === "get_work_rows" || request?.type === "background_commands";
    } catch {
        return false;
    }
}

// The host answers one request per connection and closes it. Each frame the UI
// sends gets its own connection; the socket path is kept for reconnects.
// Replies are framed per connection and forwarded as whole lines, so two
// answers in flight never interleave inside one frame.
export class HostPipe {
    private socketPath: string | undefined;
    private generation = 0;
    private readonly sockets = new Set<Socket>();

    constructor(
        private readonly emit: (event: DesktopEvent) => void,
        private readonly onReply?: (request: string, reply: string) => void,
        private readonly timeoutMs = EXCHANGE_TIMEOUT_MS,
    ) {}

    connect(socketPath: string): void {
        this.close();
        this.socketPath = socketPath;
    }

    send(text: string): void {
        const socketPath = this.socketPath;
        if (socketPath === undefined) return;
        const generation = this.generation;
        const optionalWork = isOptionalWorkRequest(text);
        const socket = createConnection(socketPath);
        socket.setEncoding("utf8");
        this.sockets.add(socket);
        let buffered = "";
        let received = false;
        let answered = false;
        let lost = false;
        let timedOut = false;
        let identity = false;
        try { identity = JSON.parse(text).type === "host_identity"; } catch {}
        const timeout = identity ? setTimeout(() => {
            if (!answered) lose("The host did not answer in time.");
            else { timedOut = true; socket.destroy(); }
        }, this.timeoutMs) : undefined;
        if (!identity) socket.setTimeout(this.timeoutMs, () => {
            timedOut = true;
            socket.destroy();
        });
        const current = (): boolean => this.generation === generation;
        const lose = (reason: string): void => {
            if (lost) return;
            lost = true;
            clearTimeout(timeout);
            socket.destroy();
            if (current() && !optionalWork) this.emit({ type: "disconnected", reason });
        };
        socket.once("connect", () => socket.write(text));
        socket.on("data", (chunk: string) => {
            received = true;
            buffered += chunk;
            for (;;) {
                const newline = buffered.indexOf("\n");
                if (newline === -1) break;
                const line = buffered.slice(0, newline + 1);
                buffered = buffered.slice(newline + 1);
                if (line.trim().length === 0) continue;
                let value: unknown;
                try { value = JSON.parse(line); } catch {
                    lose("The host sent a frame that is not JSON.");
                    return;
                }
                if (identity && !isHostIdentity(value)) {
                    lose("The host returned an invalid host_identity response.");
                    return;
                }
                answered = true;
                if (current()) {
                    this.onReply?.(text, line);
                    this.emit({ type: "frame", text: line });
                }
            }
            if (buffered.length > MAX_FRAME_BYTES) {
                lose("The host sent a frame larger than this client accepts.");
            }
        });
        socket.once("error", (error: NodeJS.ErrnoException) => lose(describeFailure(error)));
        socket.once("close", () => {
            clearTimeout(timeout);
            this.sockets.delete(socket);
            if (!lost && !timedOut && (!received || !answered || buffered.trim().length > 0)) {
                lose("The host closed the connection before it answered.");
            }
        });
    }

    close(): void {
        this.generation += 1;
        this.socketPath = undefined;
        for (const socket of this.sockets) socket.destroy();
        this.sockets.clear();
    }
}

function isHostIdentity(value: unknown): boolean {
    if (typeof value !== "object" || value === null) return false;
    const identity = value as Record<string, unknown>;
    return identity.type === "host_identity"
        && typeof identity.pid === "number"
        && Number.isSafeInteger(identity.pid)
        && typeof identity.protocol_version === "number"
        && (identity.capabilities === undefined
            || (Array.isArray(identity.capabilities)
                && identity.capabilities.every((entry) => typeof entry === "string")));
}

export function describeFailure(error: NodeJS.ErrnoException): string {
    return error.code === "ENOENT" || error.code === "ECONNREFUSED"
        ? "The host is not running."
        : error.message;
}
