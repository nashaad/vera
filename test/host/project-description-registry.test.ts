import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COORDINATOR_AGENT, THREAD_AGENT } from "../../extensions/projects/agents.ts";
import { openProjects } from "../../extensions/projects/runtime.ts";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { emptyUsage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const TEMPLATE = "## Goals\n\n## Scope\n\n## Budget\n\n## Decisions\n";

function hash(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

function textResponse(text: string) {
    return {
        role: "assistant" as const,
        content: [{ type: "text" as const, text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop" as const,
    };
}

test("@core a coordinator's description tools run through the registry", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-description-registry-"));
    const profile = join(root, "profile");
    await mkdir(profile);
    const projects = openProjects(profile);
    const projectId = (projects.handle("create", { title: "Crow chart" }) as { id: string }).id;
    projects.handle("add-session", {
        project_id: projectId,
        session_id: "coordinator-description",
        role: "coordinator",
    });
    projects.handle("add-session", {
        project_id: projectId,
        session_id: "thread-close",
        role: "thread",
    });
    const written = "## Goals\n\nship it\n";
    const faux = new FauxAdapter([
        {
            role: "assistant",
            content: [{
                type: "tool_call",
                id: "read-description",
                name: "read_description",
                input: {},
            }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "tool_use",
        },
        {
            role: "assistant",
            content: [{
                type: "tool_call",
                id: "write-description",
                name: "write_description",
                input: { text: written, base_version: hash(TEMPLATE) },
            }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "tool_use",
        },
        {
            role: "assistant",
            content: [{
                type: "tool_call",
                id: "close-thread",
                name: "close_thread",
                input: { thread_id: "thread-close" },
            }],
            source: { provider: "faux", api: "scripted", model: "test" },
            usage: emptyUsage(),
            stopReason: "tool_use",
        },
        textResponse("done"),
    ]);
    let offered: string[] = [];
    const registry = new AgentRegistry({
        createAdapter: () => ({
            stream(request) {
                if (request.tools !== undefined) {
                    offered = request.tools.map((tool) => tool.name);
                }
                return faux.stream(request);
            },
        }),
        model: "faux/test",
        approvalMode: "auto",
        registeredAgents: [COORDINATOR_AGENT, THREAD_AGENT],
        projectRequest: async (name, payload) => projects.handle(name as never, payload as never),
    });
    try {
        const coordinator = await registry.create({
            id: "coordinator-description",
            workspace: root,
            sessionPath: join(root, "coordinator.jsonl"),
            agentName: "coordinator",
        });
        await registry.create({
            id: "thread-close",
            workspace: root,
            sessionPath: join(root, "thread.jsonl"),
            agentName: "thread",
        });
        const attachment = coordinator.attach();
        expect((await attachment.receive()).type).toBe("history");
        attachment.send({ type: "prompt", content: "read and write the description" });
        while ((await attachment.receive()).type !== "turn_finished") {
            // Consume the ordered update stream to the turn boundary.
        }

        const store = await SessionStore.open(join(root, "coordinator.jsonl"));
        expect(offered).toContain("read_description");
        expect(offered).toContain("write_description");
        expect(offered).toContain("close_thread");
        const results = store.messages()
            .filter((message) => message.role === "tool_result")
            .map((message) => message.role === "tool_result" ? message.content[0]?.text : undefined);
        expect(results).toEqual([
            JSON.stringify({ text: TEMPLATE, version: hash(TEMPLATE) }),
            JSON.stringify({ version: hash(written) }),
            JSON.stringify({ thread_id: "thread-close", closed: true }),
        ]);
        expect(await readFile(join(profile, "projects", projectId, "description.md"), "utf8"))
            .toBe(written);
    } finally {
        await registry.close();
        projects.dispose();
        await rm(root, { recursive: true, force: true });
    }
});
