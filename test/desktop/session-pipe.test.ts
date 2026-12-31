import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { attachLine, SessionPipe } from "../../clients/desktop/src/session-pipe.ts";
import { SessionPanes } from "../../clients/desktop/src/session-panes.ts";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

interface Fake {
    readonly path: string;
    readonly received: string[];
    readonly sockets: Socket[];
}

// Records every line each client writes, in arrival order across connections.
function serve(onConnection?: (socket: Socket, index: number) => void): Fake {
    const dir = mkdtempSync(join(tmpdir(), "vera-session-"));
    const path = join(dir, "s");
    const fake: { path: string; received: string[]; sockets: Socket[] } = { path, received: [], sockets: [] };
    const server: Server = createServer((socket) => {
        let buffered = "";
        const index = fake.sockets.length;
        fake.sockets.push(socket);
        socket.setEncoding("utf8");
        socket.on("error", () => {});
        socket.on("data", (chunk: string) => {
            buffered += chunk;
            for (;;) {
                const newline = buffered.indexOf("\n");
                if (newline === -1) break;
                fake.received.push(buffered.slice(0, newline + 1));
                buffered = buffered.slice(newline + 1);
            }
        });
        onConnection?.(socket, index);
    });
    server.listen(path);
    cleanups.push(() => {
        for (const socket of fake.sockets) socket.destroy();
        server.close();
        rmSync(dir, { recursive: true, force: true });
    });
    return fake;
}

async function until(done: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
        if (done()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("The condition never became true.");
}

async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 60));
}

function collect(hidesReasoning: () => boolean = () => false): { events: DesktopEvent[]; pipe: SessionPipe } {
    const events: DesktopEvent[] = [];
    const pipe = new SessionPipe((event) => events.push(event), "subagent", hidesReasoning);
    cleanups.push(() => pipe.close());
    return { events, pipe };
}

const ATTACH_AGENT_A = `${JSON.stringify({
    type: "attach",
    agent_id: "agent-a",
    requested_capabilities: ["agent.history-paging.v1", "agent.image-read.v1", "agent.overview.v1", "prompt-queue.withdraw-correlated.v1", "session.title.v1", "host.stop-wait.v1", "session.folders.v1"],
})}\n`;

test("@core watch attaches with the history and stop-wait capabilities and emits each host line", async () => {
    const fake = serve((socket) => {
        socket.write(`${JSON.stringify({ type: "one" })}\n${JSON.stringify({ type: "two" })}\n`);
        socket.write('{"type":"thr');
        setTimeout(() => socket.write('ee"}\n'), 20);
    });
    const { events, pipe } = collect();
    pipe.connect(fake.path);
    pipe.watch("agent-a");
    await until(() => events.length === 3);
    expect(fake.received[0]).toBe(ATTACH_AGENT_A);
    expect(events).toEqual([
        { type: "session_frame", pane: "subagent", agentId: "agent-a", text: `${JSON.stringify({ type: "one" })}\n` },
        { type: "session_frame", pane: "subagent", agentId: "agent-a", text: `${JSON.stringify({ type: "two" })}\n` },
        { type: "session_frame", pane: "subagent", agentId: "agent-a", text: `${JSON.stringify({ type: "three" })}\n` },
    ]);
});

test("@core only the main pane and Chat tabs ask for screen opens, project session and change events", async () => {
    const fake = serve((socket) => {
        socket.write(`${JSON.stringify({ type: "session_show", agent_id: "agent-a", target: "dialog.themes" })}\n`);
    });
    const events: DesktopEvent[] = [];
    const pipe = new SessionPipe((event) => events.push(event), "main", () => false);
    cleanups.push(() => pipe.close());
    pipe.connect(fake.path);
    pipe.watch("agent-a");
    await until(() => events.length === 1);
    expect(JSON.parse(fake.received[0] ?? "{}").requested_capabilities).toEqual([
        "agent.history-paging.v1",
        "agent.image-read.v1",
        "agent.overview.v1",
        "prompt-queue.withdraw-correlated.v1",
        "session.title.v1",
        "host.stop-wait.v1",
        "session.folders.v1",
        "session.show-window.v1",
        "projects.sessions.v1",
        "projects.changes.v1",
    ]);
    expect(events[0]).toEqual({
        type: "session_frame",
        pane: "main",
        agentId: "agent-a",
        text: `${JSON.stringify({ type: "session_show", agent_id: "agent-a", target: "dialog.themes" })}\n`,
    });
    expect(JSON.parse(ATTACH_AGENT_A).requested_capabilities).not.toContain("session.show-window.v1");
    expect(JSON.parse(ATTACH_AGENT_A).requested_capabilities).not.toContain("projects.sessions.v1");
    expect(JSON.parse(attachLine("agent-a", false, "chat:2")).requested_capabilities).toContain("session.show-window.v1");
    expect(JSON.parse(attachLine("agent-a", false, "chat:2")).requested_capabilities).toContain("projects.sessions.v1");
    expect(JSON.parse(attachLine("agent-a", false, "subagent")).requested_capabilities).not.toContain("session.show-window.v1");
    expect(JSON.parse(attachLine("agent-a", false, "subagent")).requested_capabilities).not.toContain("projects.sessions.v1");
});

test("@core a line arriving in many chunks is emitted whole, with the lines around it", async () => {
    const large = `${JSON.stringify({ type: "image_attachment", data_base64: "a".repeat(27 * 1024 * 1024) })}\n`;
    const host = serve((socket) => {
        socket.write(`${ATTACH_AGENT_A}${large.slice(0, 10)}`);
        socket.write(large.slice(10));
        socket.write('{"type":"status"}\n');
    });
    const { events, pipe } = collect();
    pipe.connect(host.path);
    pipe.watch("agent-a");

    await until(() => events.length === 3);
    expect(events.map((event) => event.type === "session_frame" ? event.text.length : 0))
        .toEqual([ATTACH_AGENT_A.length, large.length, '{"type":"status"}\n'.length]);
}, 10_000);

test("@core a host restart notice reaches the page as a session frame before the watch closes", async () => {
    const notice = `${JSON.stringify({ type: "host_restarting", build_id: "build-2" })}\n`;
    const fake = serve((socket) => {
        socket.write(notice);
        setTimeout(() => socket.end(), 20);
    });
    const { events, pipe } = collect();
    pipe.connect(fake.path);
    pipe.watch("agent-a");
    await until(() => events.length === 2);
    expect(events[0]).toEqual({ type: "session_frame", pane: "subagent", agentId: "agent-a", text: notice });
    expect(events[1]).toMatchObject({ type: "session_closed", pane: "subagent", agentId: "agent-a" });
});

test("send writes a request line on the open watch", async () => {
    const fake = serve();
    const { pipe } = collect();
    pipe.connect(fake.path);
    pipe.watch("agent-a");
    await until(() => fake.received.length === 1);
    pipe.send('{"type":"history"}\n');
    await until(() => fake.received.length === 2);
    expect(fake.received[1]).toBe('{"type":"history"}\n');
});

test("a redirect re-opens the watch on the new socket path without emitting the redirect line", async () => {
    const target = serve((socket) => {
        socket.write(`${JSON.stringify({ type: "moved-frame" })}\n`);
    });
    const origin = serve((socket) => {
        socket.write(`${JSON.stringify({ type: "agent_location_changed", socket_path: target.path })}\n`);
    });
    const { events, pipe } = collect();
    pipe.connect(origin.path);
    pipe.watch("agent-a");
    await until(() => events.length === 1);
    expect(target.received).toEqual([ATTACH_AGENT_A]);
    expect(events).toEqual([
        { type: "session_frame", pane: "subagent", agentId: "agent-a", text: `${JSON.stringify({ type: "moved-frame" })}\n` },
    ]);
});

test("a second redirect closes the session with a reason", async () => {
    const last = serve();
    const middle = serve((socket) => {
        socket.write(`${JSON.stringify({ type: "agent_location_changed", socket_path: last.path })}\n`);
    });
    const origin = serve((socket) => {
        socket.write(`${JSON.stringify({ type: "agent_location_changed", socket_path: middle.path })}\n`);
    });
    const { events, pipe } = collect();
    pipe.connect(origin.path);
    pipe.watch("agent-a");
    await until(() => events.length === 1);
    await settle();
    expect(events).toEqual([
        { type: "session_closed", pane: "subagent", agentId: "agent-a", reason: "The host moved this session more than once." },
    ]);
    expect(last.received).toEqual([]);
});

test("unwatch writes a detach line, closes, and emits nothing", async () => {
    const fake = serve();
    const { events, pipe } = collect();
    pipe.connect(fake.path);
    pipe.watch("agent-a");
    await until(() => fake.received.length === 1);
    pipe.unwatch();
    await until(() => fake.received.length === 2);
    expect(fake.received[1]).toBe('{"type":"detach"}\n');
    await settle();
    expect(events).toEqual([]);
});

test("a host-side close emits session_closed once", async () => {
    const fake = serve((socket, index) => {
        if (index === 0) setTimeout(() => socket.end(), 20);
    });
    const { events, pipe } = collect();
    pipe.connect(fake.path);
    pipe.watch("agent-a");
    await until(() => events.length >= 1);
    await settle();
    expect(events).toEqual([
        { type: "session_closed", pane: "subagent", agentId: "agent-a", reason: "The host closed this session." },
    ]);
});

test("a missing host reports that the host is not running", async () => {
    const { events, pipe } = collect();
    pipe.connect(join(tmpdir(), "vera-session-missing", "s"));
    pipe.watch("agent-a");
    await until(() => events.length === 1);
    expect(events).toEqual([
        { type: "session_closed", pane: "subagent", agentId: "agent-a", reason: "The host is not running." },
    ]);
});

test("a replaced watch emits nothing from its old socket", async () => {
    const fake = serve();
    const { events, pipe } = collect();
    pipe.connect(fake.path);
    pipe.watch("agent-a");
    await until(() => fake.received.length === 1);
    pipe.watch("agent-b");
    await until(() => fake.received.length === 2);
    expect(fake.received[1]).toBe(
        `${JSON.stringify({ type: "attach", agent_id: "agent-b", requested_capabilities: ["agent.history-paging.v1", "agent.image-read.v1", "agent.overview.v1", "prompt-queue.withdraw-correlated.v1", "session.title.v1", "host.stop-wait.v1", "session.folders.v1"] })}\n`,
    );
    fake.sockets[0]?.write(`${JSON.stringify({ type: "stale" })}\n`);
    await settle();
    expect(events).toEqual([]);
    fake.sockets[1]?.write(`${JSON.stringify({ type: "fresh" })}\n`);
    await until(() => events.length === 1);
    expect(events).toEqual([
        { type: "session_frame", pane: "subagent", agentId: "agent-b", text: `${JSON.stringify({ type: "fresh" })}\n` },
    ]);
});

function capabilitiesOf(line: string | undefined): unknown {
    return (JSON.parse(line ?? "{}") as { requested_capabilities?: unknown }).requested_capabilities;
}

test("@core a watch asks for reasoning progress only while reasoning is hidden", async () => {
    const fake = serve();
    let hidden = true;
    const { pipe } = collect(() => hidden);
    pipe.connect(fake.path);
    pipe.watch("agent-a");
    await until(() => fake.received.length === 1);
    expect(capabilitiesOf(fake.received[0])).toEqual(["agent.history-paging.v1", "agent.image-read.v1", "agent.overview.v1", "prompt-queue.withdraw-correlated.v1", "session.title.v1", "host.stop-wait.v1", "session.folders.v1", "agent.reasoning-progress.v1"]);
    hidden = false;
    pipe.watch("agent-a");
    await until(() => fake.received.length === 2);
    expect(capabilitiesOf(fake.received[1])).toEqual(["agent.history-paging.v1", "agent.image-read.v1", "agent.overview.v1", "prompt-queue.withdraw-correlated.v1", "session.title.v1", "host.stop-wait.v1", "session.folders.v1"]);
});

test("@core a redirected watch reads the reasoning choice again when it attaches", async () => {
    let hidden = true;
    const target = serve();
    const origin = serve((socket) => {
        socket.once("data", () => {
            hidden = false;
            socket.write(`${JSON.stringify({ type: "agent_location_changed", socket_path: target.path })}\n`);
        });
    });
    const { pipe } = collect(() => hidden);
    pipe.connect(origin.path);
    pipe.watch("agent-a");
    await until(() => target.received.length === 1);
    expect(capabilitiesOf(origin.received[0])).toContain("agent.reasoning-progress.v1");
    expect(capabilitiesOf(target.received[0])).toEqual(["agent.history-paging.v1", "agent.image-read.v1", "agent.overview.v1", "prompt-queue.withdraw-correlated.v1", "session.title.v1", "host.stop-wait.v1", "session.folders.v1"]);
});

test("@core reattach opens the same agent again with the current choice and drops the old socket", async () => {
    const fake = serve();
    let hidden = false;
    const { events, pipe } = collect(() => hidden);
    pipe.connect(fake.path);
    pipe.watch("agent-a");
    await until(() => fake.received.length === 1);
    hidden = true;
    pipe.reattach();
    await until(() => fake.received.length === 2);
    expect(JSON.parse(fake.received[1] ?? "{}")).toMatchObject({ type: "attach", agent_id: "agent-a" });
    expect(capabilitiesOf(fake.received[1])).toContain("agent.reasoning-progress.v1");
    fake.sockets[0]?.write(`${JSON.stringify({ type: "stale" })}\n`);
    fake.sockets[1]?.write(`${JSON.stringify({ type: "fresh" })}\n`);
    await until(() => events.length === 1);
    await settle();
    expect(events).toEqual([
        { type: "session_frame", pane: "subagent", agentId: "agent-a", text: `${JSON.stringify({ type: "fresh" })}\n` },
    ]);
});

test("reattach does nothing without an open watch", async () => {
    const fake = serve();
    const { events, pipe } = collect();
    pipe.connect(fake.path);
    pipe.reattach();
    pipe.watch("agent-a");
    await until(() => fake.received.length === 1);
    pipe.unwatch();
    pipe.reattach();
    await settle();
    expect(fake.sockets).toHaveLength(1);
    expect(events).toEqual([]);
});

test("@core the attached frame supplies the workspace only for its current watch", async () => {
    const fake = serve((socket) => {
        socket.write(`${JSON.stringify({ type: "attached", agent_id: "agent-a", workspace: "/tmp/work", background_agents: {} })}\n`);
    });
    const { pipe } = collect();
    pipe.connect(fake.path);
    pipe.watch("agent-a");
    await until(() => pipe.workspaceFor("agent-a") !== undefined);
    expect(pipe.workspaceFor("agent-a")).toBe("/tmp/work");
    expect(pipe.workspaceFor("agent-b")).toBeUndefined();
    pipe.watch("agent-b");
    expect(pipe.workspaceFor("agent-a")).toBeUndefined();
    await until(() => fake.received.length === 2);
    expect(pipe.workspaceFor("agent-b")).toBeUndefined();
    pipe.unwatch();
    expect(pipe.workspaceFor("agent-b")).toBeUndefined();
});

test("@core workspace lookup uses only current main and chat attached watches", async () => {
    const fake = serve();
    const events: DesktopEvent[] = [];
    const panes = new SessionPanes((event) => events.push(event), () => false);
    cleanups.push(() => panes.close());
    panes.connect(fake.path);
    const main = panes.get("main")!;
    const chat = panes.get("chat:2")!;
    const other = panes.get("chat:3")!;
    const subagent = panes.get("subagent")!;
    expect(panes.get("chat:16")).toBeUndefined();
    expect(panes.workspaceFor("agent-a")).toBeUndefined();

    subagent.watch("agent-a");
    await until(() => fake.received.length === 1);
    fake.sockets[0]!.write(`${JSON.stringify({ type: "attached", agent_id: "agent-a", workspace: "/subagent" })}\n`);
    await until(() => events.length === 1);
    expect(panes.workspaceFor("agent-a")).toBeUndefined();

    main.watch("agent-a");
    await until(() => fake.received.length === 2);
    fake.sockets[1]!.write(`${JSON.stringify({ type: "attached", agent_id: "agent-b", workspace: "/wrong" })}\n`);
    await until(() => events.length === 2);
    expect(panes.workspaceFor("agent-a")).toBeUndefined();

    chat.watch("agent-a");
    await until(() => fake.received.length === 3);
    expect(panes.workspaceFor("agent-a")).toBeUndefined();
    fake.sockets[2]!.write(`${JSON.stringify({ type: "attached", agent_id: "agent-a", workspace: "relative" })}\n`);
    await until(() => events.length === 3);
    expect(panes.workspaceFor("agent-a")).toBeUndefined();

    chat.watch("agent-a");
    await until(() => fake.received.length === 4);
    fake.sockets[3]!.write(`${JSON.stringify({ type: "attached", agent_id: "agent-a", workspace: "/chat" })}\n`);
    await until(() => panes.workspaceFor("agent-a") === "/chat");
    expect(panes.workspaceFor("agent-b")).toBeUndefined();

    other.watch("agent-a");
    await until(() => fake.received.length === 5);
    fake.sockets[4]!.write(`${JSON.stringify({ type: "attached", agent_id: "agent-a", workspace: "/other" })}\n`);
    await until(() => events.length === 5);
    expect(panes.workspaceFor("agent-a")).toBe("/chat");
    chat.unwatch();
    expect(panes.workspaceFor("agent-a")).toBe("/other");
    other.watch("agent-b");
    expect(panes.workspaceFor("agent-a")).toBeUndefined();
    await until(() => fake.received.some((line) => JSON.parse(line).agent_id === "agent-b"));
    panes.close();
    expect(panes.workspaceFor("agent-a")).toBeUndefined();
});

test("a mismatched attached frame and a relative workspace are ignored", async () => {
    const mismatched = serve((socket) => {
        socket.write(`${JSON.stringify({ type: "attached", agent_id: "agent-b", workspace: "/tmp/work", background_agents: {} })}\n`);
    });
    const { pipe } = collect();
    pipe.connect(mismatched.path);
    pipe.watch("agent-a");
    await until(() => mismatched.received.length === 1);
    await settle();
    expect(pipe.workspaceFor("agent-a")).toBeUndefined();
    pipe.close();

    const relative = serve((socket) => {
        socket.write(`${JSON.stringify({ type: "attached", agent_id: "agent-a", workspace: "work", background_agents: {} })}\n`);
    });
    const second = collect();
    second.pipe.connect(relative.path);
    second.pipe.watch("agent-a");
    await until(() => relative.received.length === 1);
    await settle();
    expect(second.pipe.workspaceFor("agent-a")).toBeUndefined();
});
