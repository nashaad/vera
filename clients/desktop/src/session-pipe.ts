import { createConnection, type Socket } from "node:net";
import { isAbsolute } from "node:path";

import {
    HOST_CAPABILITY_AGENT_HISTORY_PAGING,
    HOST_CAPABILITY_AGENT_IMAGE_READ,
    HOST_CAPABILITY_AGENT_OVERVIEW,
    HOST_CAPABILITY_AGENT_REASONING_PROGRESS,
    HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED,
    HOST_CAPABILITY_PROJECT_CHANGES,
    HOST_CAPABILITY_PROJECT_SESSIONS,
    HOST_CAPABILITY_SESSION_FOLDERS,
    HOST_CAPABILITY_SESSION_SHOW_WINDOW,
    HOST_CAPABILITY_SESSION_TITLE,
    HOST_CAPABILITY_STOP_WAIT,
} from "../../../src/host/capabilities.ts";
import { MAX_FRAME_BYTES } from "../../../src/host/connection.ts";
import type { DesktopEvent, SessionPane } from "../../ui/src/protocol/bridge.ts";
import { isChatPane } from "../../ui/src/protocol/panes.ts";
import { describeFailure } from "./host-pipe.ts";

const MAX_REDIRECTS = 1;
const CLOSED_BY_HOST = "The host closed this session.";
const FRAME_TOO_LARGE = "The host sent a frame larger than this client accepts.";
const MOVED_TWICE = "The host moved this session more than once.";
const DETACH_LINE = `${JSON.stringify({ type: "detach" })}\n`;

interface Watch {
    readonly agentId: string;
    readonly socket: Socket;
    readonly generation: number;
    readonly redirects: number;
    // Named by the host's attached frame; undefined until that frame arrives.
    workspace: string | undefined;
    connected: boolean;
    finished: boolean;
}

// One watch connection for the session shown in one pane. Replacing or detaching it
// retires its generation first, so the old socket's close or error emits nothing.
export class SessionPipe {
    private socketPath: string | undefined;
    private watchState: Watch | undefined;
    private generation = 0;

    // `hidesReasoning` is read at every attach, so a watch opened or re-attached after the flag changed follows it.
    constructor(
        private readonly emit: (event: DesktopEvent) => void,
        private readonly pane: SessionPane,
        private readonly hidesReasoning: () => boolean,
    ) {}

    connect(socketPath: string): void {
        this.stop();
        this.socketPath = socketPath;
    }

    close(): void {
        this.stop();
        this.socketPath = undefined;
    }

    watch(agentId: string): void {
        this.stop();
        const socketPath = this.socketPath;
        if (socketPath === undefined) {
            this.emit({ type: "session_closed", pane: this.pane, agentId, reason: "The host is not running." });
            return;
        }
        this.open(agentId, socketPath, 0);
    }

    // Attaches the open watch again from the start, so the host applies the capabilities chosen now.
    reattach(): void {
        const state = this.watchState;
        if (state !== undefined) this.watch(state.agentId);
    }

    send(text: string): void {
        const state = this.watchState;
        if (state === undefined || !state.connected) return;
        state.socket.write(text);
    }

    // The host's attached frame names the session's workspace. It belongs to the
    // current watch, so replacing, detaching or losing the watch drops it too.
    workspaceFor(agentId: string): string | undefined {
        const state = this.watchState;
        if (state === undefined || !this.isCurrent(state) || state.agentId !== agentId) return undefined;
        return state.workspace;
    }

    unwatch(): void {
        const state = this.watchState;
        if (state === undefined) return;
        this.generation += 1;
        this.watchState = undefined;
        if (state.connected) {
            state.socket.write(DETACH_LINE);
            state.socket.end();
        } else {
            state.socket.destroy();
        }
    }

    private stop(): void {
        this.generation += 1;
        const state = this.watchState;
        this.watchState = undefined;
        state?.socket.destroy();
    }

    private open(agentId: string, socketPath: string, redirects: number): void {
        const socket = createConnection(socketPath);
        socket.setEncoding("utf8");
        const state: Watch = {
            agentId,
            socket,
            generation: this.generation,
            redirects,
            workspace: undefined,
            connected: false,
            finished: false,
        };
        this.watchState = state;
        // The chunks of the line that has not ended yet.
        let parts: string[] = [];
        let held = 0;
        let firstLine = true;
        socket.once("connect", () => {
            state.connected = true;
            socket.write(attachLine(agentId, this.hidesReasoning(), this.pane));
        });
        socket.on("data", (chunk: string) => {
            parts.push(chunk);
            held += chunk.length;
            // Joined only once a line ends, so an image reply is not searched again for every chunk of it.
            if (!chunk.includes("\n")) {
                if (held > MAX_FRAME_BYTES) this.finish(state, FRAME_TOO_LARGE);
                return;
            }
            let buffered = parts.join("");
            for (;;) {
                const newline = buffered.indexOf("\n");
                if (newline === -1) break;
                const line = buffered.slice(0, newline + 1);
                buffered = buffered.slice(newline + 1);
                if (firstLine) {
                    firstLine = false;
                    const target = redirectTarget(line);
                    if (target !== undefined) {
                        this.redirect(state, target);
                        return;
                    }
                    state.workspace = attachedWorkspace(line, agentId);
                }
                if (this.isCurrent(state)) this.emit({ type: "session_frame", pane: this.pane, agentId, text: line });
            }
            parts = [buffered];
            held = buffered.length;
            if (held > MAX_FRAME_BYTES) this.finish(state, FRAME_TOO_LARGE);
        });
        socket.once("error", (error: NodeJS.ErrnoException) => this.finish(state, describeFailure(error)));
        socket.once("close", () => this.finish(state, CLOSED_BY_HOST));
    }

    private redirect(state: Watch, socketPath: string): void {
        if (!this.isCurrent(state)) return;
        this.stop();
        if (state.redirects >= MAX_REDIRECTS) {
            this.emit({ type: "session_closed", pane: this.pane, agentId: state.agentId, reason: MOVED_TWICE });
            return;
        }
        this.open(state.agentId, socketPath, state.redirects + 1);
    }

    private finish(state: Watch, reason: string): void {
        if (state.finished) return;
        state.finished = true;
        state.socket.destroy();
        if (!this.isCurrent(state)) return;
        this.watchState = undefined;
        this.emit({ type: "session_closed", pane: this.pane, agentId: state.agentId, reason });
    }

    private isCurrent(state: Watch): boolean {
        return state.generation === this.generation;
    }
}

// The main pane and the Chat tabs are asked to open screens, which a Help chat does; the subagent pane is a read-only view.
export function attachLine(agentId: string, hidesReasoning: boolean, pane: SessionPane = "main"): string {
    const capabilities = [
        HOST_CAPABILITY_AGENT_HISTORY_PAGING,
        HOST_CAPABILITY_AGENT_IMAGE_READ,
        HOST_CAPABILITY_AGENT_OVERVIEW,
        HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED,
        HOST_CAPABILITY_SESSION_TITLE,
        HOST_CAPABILITY_STOP_WAIT,
        HOST_CAPABILITY_SESSION_FOLDERS,
    ];
    if (hidesReasoning) capabilities.push(HOST_CAPABILITY_AGENT_REASONING_PROGRESS);
    if (pane === "main" || isChatPane(pane)) {
        capabilities.push(HOST_CAPABILITY_SESSION_SHOW_WINDOW);
        capabilities.push(HOST_CAPABILITY_PROJECT_SESSIONS);
        capabilities.push(HOST_CAPABILITY_PROJECT_CHANGES);
    }
    return `${JSON.stringify({ type: "attach", agent_id: agentId, requested_capabilities: capabilities })}\n`;
}

// The host answers a watch with the attached frame first; it carries the workspace
// that file editing is allowed to touch for as long as this watch is current.
function attachedWorkspace(line: string, agentId: string): string | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const value = parsed as { type?: unknown; agent_id?: unknown; workspace?: unknown };
    if (value.type !== "attached" || value.agent_id !== agentId) return undefined;
    if (typeof value.workspace !== "string" || !isAbsolute(value.workspace)) return undefined;
    return value.workspace;
}

// The host answers a watch on the wrong socket with one location line before anything else.
function redirectTarget(line: string): string | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const value = parsed as { type?: unknown; socket_path?: unknown };
    if (value.type !== "agent_location_changed") return undefined;
    if (typeof value.socket_path !== "string" || !isAbsolute(value.socket_path)) return undefined;
    return value.socket_path;
}
