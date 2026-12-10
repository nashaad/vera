import { afterEach, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_PROJECT_SESSIONS } from "../../src/host/capabilities.ts";
import type { ProjectSessionAdded } from "../../src/host/project-sessions.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer } from "../../src/host/server.ts";
import { socketTest } from "../support/socket-probe.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-project-sessions-"));
    temporaryDirectories.push(directory);
    return directory;
}

interface WireProbe {
    readonly lines: string[];
    write(text: string): void;
    close(): void;
}

async function attachProbe(socketPath: string, agentId: string, capabilities: readonly string[]): Promise<WireProbe> {
    const socket = createConnection(socketPath);
    socket.setEncoding("utf8");
    const lines: string[] = [];
    let buffered = "";
    socket.on("data", (chunk: string) => {
        buffered += chunk;
        for (;;) {
            const newline = buffered.indexOf("\n");
            if (newline === -1) break;
            lines.push(buffered.slice(0, newline));
            buffered = buffered.slice(newline + 1);
        }
    });
    await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
    });
    const probe: WireProbe = {
        lines,
        write(text) {
            socket.write(text);
        },
        close() {
            socket.destroy();
        },
    };
    probe.write(`${JSON.stringify({ type: "attach", agent_id: agentId, requested_capabilities: capabilities })}\n`);
    return probe;
}

async function waitForLine(
    lines: readonly string[],
    predicate: (value: Record<string, unknown>) => boolean,
    timeoutMs = 1_000,
): Promise<Record<string, unknown> | undefined> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        for (const line of lines) {
            let value: unknown;
            try {
                value = JSON.parse(line);
            } catch {
                continue;
            }
            if (typeof value === "object" && value !== null && predicate(value as Record<string, unknown>)) {
                return value as Record<string, unknown>;
            }
        }
        if (Date.now() >= deadline) return undefined;
        await Bun.sleep(5);
    }
}

function hub() {
    const listeners = new Set<(added: ProjectSessionAdded) => void>();
    return {
        subscribe(listener: (added: ProjectSessionAdded) => void) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        publish(added: ProjectSessionAdded) {
            for (const listener of [...listeners]) listener(added);
        },
    };
}

socketTest("a client that negotiated projects.sessions.v1 receives project_session_added", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const agent = new ResidentAgent("coordinator-1", "/work/one");
    const projectSessions = hub();
    const server = await startHostServer({
        socketPath,
        lockPath: join(directory, "host.json"),
        capabilities: [HOST_CAPABILITY_PROJECT_SESSIONS],
        findAgent: () => agent,
        subscribeProjectSessions: projectSessions.subscribe,
    });
    const probe = await attachProbe(socketPath, agent.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_PROJECT_SESSIONS]);
    try {
        const attached = await waitForLine(probe.lines, (value) => value.type === "attached");
        expect(attached?.capabilities).toContain(HOST_CAPABILITY_PROJECT_SESSIONS);
        projectSessions.publish({ project_id: "project-1", session_id: "thread-1", title: "Crow fix" });
        const added = await waitForLine(probe.lines, (value) => value.type === "project_session_added");
        expect(added).toEqual({
            type: "project_session_added",
            project_id: "project-1",
            session_id: "thread-1",
            title: "Crow fix",
        });
    } finally {
        probe.close();
        agent.close();
        await server.close();
    }
});

socketTest("a client that did not negotiate projects.sessions.v1 is never sent project_session_added", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const agent = new ResidentAgent("coordinator-1", "/work/one");
    const projectSessions = hub();
    const server = await startHostServer({
        socketPath,
        lockPath: join(directory, "host.json"),
        capabilities: [HOST_CAPABILITY_PROJECT_SESSIONS],
        findAgent: () => agent,
        subscribeProjectSessions: projectSessions.subscribe,
    });
    const probe = await attachProbe(socketPath, agent.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING]);
    try {
        expect(await waitForLine(probe.lines, (value) => value.type === "attached")).toBeDefined();
        projectSessions.publish({ project_id: "project-1", session_id: "thread-1", title: "Crow fix" });
        expect(await waitForLine(probe.lines, (value) => value.type === "project_session_added", 100)).toBeUndefined();
        expect(probe.lines.some((line) => line.includes("project_session_added"))).toBe(false);
    } finally {
        probe.close();
        agent.close();
        await server.close();
    }
});

socketTest("project_session_added is not replayed to a later attachment", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const agent = new ResidentAgent("coordinator-1", "/work/one");
    const projectSessions = hub();
    const server = await startHostServer({
        socketPath,
        lockPath: join(directory, "host.json"),
        capabilities: [HOST_CAPABILITY_PROJECT_SESSIONS],
        findAgent: () => agent,
        subscribeProjectSessions: projectSessions.subscribe,
    });
    const first = await attachProbe(socketPath, agent.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_PROJECT_SESSIONS]);
    try {
        expect(await waitForLine(first.lines, (value) => value.type === "attached")).toBeDefined();
        projectSessions.publish({ project_id: "project-1", session_id: "thread-1", title: "Crow fix" });
        expect(await waitForLine(first.lines, (value) => value.type === "project_session_added")).toBeDefined();
        first.close();

        const second = await attachProbe(socketPath, agent.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_PROJECT_SESSIONS]);
        try {
            expect(await waitForLine(second.lines, (value) => value.type === "attached")).toBeDefined();
            expect(await waitForLine(second.lines, (value) => value.type === "project_session_added", 100)).toBeUndefined();
        } finally {
            second.close();
        }
    } finally {
        first.close();
        agent.close();
        await server.close();
    }
});
