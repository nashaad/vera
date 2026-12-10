import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_PROJECT_CHANGES } from "../../src/host/capabilities.ts";
import {
    createProjectChangeHub,
    projectChangeOf,
    publishAfterRequest,
    type ProjectChange,
} from "../../src/host/project-changes.ts";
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
    const directory = mkdtempSync(join(tmpdir(), "vera-project-changes-"));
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
    const listeners = new Set<(change: ProjectChange) => void>();
    return {
        subscribe(listener: (change: ProjectChange) => void) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        publish(change: ProjectChange) {
            for (const listener of [...listeners]) listener(change);
        },
    };
}

socketTest("a client that negotiated projects.changes.v1 receives project_changed", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const agent = new ResidentAgent("coordinator-1", "/work/one");
    const projectChanges = hub();
    const server = await startHostServer({
        socketPath,
        lockPath: join(directory, "host.json"),
        capabilities: [HOST_CAPABILITY_PROJECT_CHANGES],
        findAgent: () => agent,
        subscribeProjectChanges: projectChanges.subscribe,
    });
    const probe = await attachProbe(socketPath, agent.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_PROJECT_CHANGES]);
    try {
        const attached = await waitForLine(probe.lines, (value) => value.type === "attached");
        expect(attached?.capabilities).toContain(HOST_CAPABILITY_PROJECT_CHANGES);
        projectChanges.publish({ project_id: "project-1", change: "description" });
        expect(await waitForLine(probe.lines, (value) => value.type === "project_changed")).toEqual({
            type: "project_changed",
            project_id: "project-1",
            change: "description",
        });
    } finally {
        probe.close();
        agent.close();
        await server.close();
    }
});

socketTest("a client that did not negotiate projects.changes.v1 is never sent project_changed", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const agent = new ResidentAgent("coordinator-1", "/work/one");
    const projectChanges = hub();
    const server = await startHostServer({
        socketPath,
        lockPath: join(directory, "host.json"),
        capabilities: [HOST_CAPABILITY_PROJECT_CHANGES],
        findAgent: () => agent,
        subscribeProjectChanges: projectChanges.subscribe,
    });
    const probe = await attachProbe(socketPath, agent.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING]);
    try {
        expect(await waitForLine(probe.lines, (value) => value.type === "attached")).toBeDefined();
        projectChanges.publish({ project_id: "project-1", change: "title" });
        expect(await waitForLine(probe.lines, (value) => value.type === "project_changed", 100)).toBeUndefined();
        expect(probe.lines.some((line) => line.includes("project_changed"))).toBe(false);
    } finally {
        probe.close();
        agent.close();
        await server.close();
    }
});

socketTest("project_changed is not replayed to a later attachment", async () => {
    const directory = temporaryDirectory();
    const socketPath = join(directory, "host.sock");
    const agent = new ResidentAgent("coordinator-1", "/work/one");
    const projectChanges = hub();
    const server = await startHostServer({
        socketPath,
        lockPath: join(directory, "host.json"),
        capabilities: [HOST_CAPABILITY_PROJECT_CHANGES],
        findAgent: () => agent,
        subscribeProjectChanges: projectChanges.subscribe,
    });
    const first = await attachProbe(socketPath, agent.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_PROJECT_CHANGES]);
    try {
        expect(await waitForLine(first.lines, (value) => value.type === "attached")).toBeDefined();
        projectChanges.publish({ project_id: "project-1", change: "description" });
        expect(await waitForLine(first.lines, (value) => value.type === "project_changed")).toBeDefined();
        first.close();

        const second = await attachProbe(socketPath, agent.id, [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_PROJECT_CHANGES]);
        try {
            expect(await waitForLine(second.lines, (value) => value.type === "attached")).toBeDefined();
            expect(await waitForLine(second.lines, (value) => value.type === "project_changed", 100)).toBeUndefined();
        } finally {
            second.close();
        }
    } finally {
        first.close();
        agent.close();
        await server.close();
    }
});

expect(projectChangeOf("set-description", { project_id: "project-1", text: "x", base_version: "v" }))
    .toEqual({ project_id: "project-1", change: "description" });
expect(projectChangeOf("update", { id: "project-1", title: "Crow fix" }))
    .toEqual({ project_id: "project-1", change: "title" });
expect(projectChangeOf("get", { id: "project-1" })).toBeUndefined();
expect(projectChangeOf("set-description", undefined)).toBeUndefined();
expect(projectChangeOf("set-description", { text: "x" })).toBeUndefined();
expect(projectChangeOf("update", { id: "" })).toBeUndefined();

test("@core a successful project request publishes one change and a refused one publishes none", async () => {
    const hub = createProjectChangeHub();
    const seen: ProjectChange[] = [];
    hub.subscribe((change) => seen.push(change));

    const value = await publishAfterRequest(hub, "set-description", { project_id: "project-1", text: "x" }, async () => "written");
    expect(value).toBe("written");
    expect(seen).toEqual([{ project_id: "project-1", change: "description" }]);

    await expect(publishAfterRequest(hub, "update", { id: "project-1", title: "Crow" }, async () => {
        throw new Error("refused");
    })).rejects.toThrow("refused");
    expect(seen).toHaveLength(1);

    await publishAfterRequest(hub, "get", { id: "project-1" }, async () => "read");
    await publishAfterRequest(hub, "update", { title: "no id" }, async () => "ignored");
    expect(seen).toHaveLength(1);
});
