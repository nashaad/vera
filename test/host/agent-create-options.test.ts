import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentDefinition } from "../../src/agents/definition.ts";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const CROW: AgentDefinition = {
    name: "crow",
    description: "Test agent with a default pair.",
    instructions: "",
    defaultPair: { name: "agentpick" },
};

async function withRegistry(
    run: (input: { registry: AgentRegistry; root: string; home: string; sessionPath: string; workspace: string }) => Promise<void>,
    agents: readonly AgentDefinition[] = [CROW],
): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-create-options-"));
    const home = join(root, "home");
    const workspace = join(root, "work");
    await mkdir(home, { recursive: true });
    await mkdir(workspace, { recursive: true });
    await writeFile(join(home, "pool.json"), JSON.stringify({
        models: {
            "faux/agentpick": { tools: true, name: "agentpick" },
            "faux/chosen": { tools: true, name: "chosen" },
        },
    }));
    const registry = new AgentRegistry({
        createAdapter: () => new FauxAdapter([]),
        model: "faux/test",
        approvalMode: "auto",
        home,
        registeredAgents: agents,
        customProviderIds: () => ["faux"],
        readPool: () => [
            { provider: "faux", model: "agentpick", label: "agentpick", poolName: "agentpick", available: true, verified: true, levels: [] },
            { provider: "faux", model: "chosen", label: "chosen", poolName: "chosen", available: true, verified: true, levels: [{ id: "low", label: "Low" }, { id: "high", label: "High" }] },
        ],
    });
    try {
        await run({
            registry,
            root,
            home,
            workspace,
            sessionPath: join(root, "sessions", "s.jsonl"),
        });
    } finally {
        await registry.close();
        await rm(root, { recursive: true, force: true });
    }
}

test("@core an explicit model wins over the agent's default pair", async () => {
    await withRegistry(async ({ registry, workspace, sessionPath }) => {
        await registry.create({
            id: "s",
            workspace,
            sessionPath,
            agentName: "crow",
            model: "chosen",
        });
        const stored = await SessionStore.open(sessionPath);
        expect(stored.selectedAgent()?.name).toBe("crow");
        expect(stored.modelSettings()?.model).toBe("chosen");
    });
});

test("@core an agent alone keeps its default pair when no model is given", async () => {
    await withRegistry(async ({ registry, workspace, sessionPath }) => {
        await registry.create({ id: "s", workspace, sessionPath, agentName: "crow" });
        const stored = await SessionStore.open(sessionPath);
        expect(stored.modelSettings()?.model).toBe("agentpick");
    });
});

test("@core an unknown agent fails the create and leaves no session behind", async () => {
    await withRegistry(async ({ registry, workspace, sessionPath }) => {
        await expect(registry.create({
            id: "s",
            workspace,
            sessionPath,
            agentName: "no-such-agent",
        })).rejects.toThrow('Agent "no-such-agent" was not found.');
        expect(registry.find("s")).toBeUndefined();
        expect(registry.list()).toEqual([]);
        expect(existsSync(sessionPath)).toBe(false);
    });
});

test("@core an unknown model fails the create and leaves no session behind", async () => {
    await withRegistry(async ({ registry, workspace, sessionPath }) => {
        await expect(registry.create({
            id: "s",
            workspace,
            sessionPath,
            agentName: "crow",
            model: "not-in-library",
        })).rejects.toThrow("not-in-library is not in your model library");
        expect(registry.find("s")).toBeUndefined();
        expect(registry.list()).toEqual([]);
        expect(existsSync(sessionPath)).toBe(false);
    });
});

test("@core a reasoning effort the model publishes is stored with the new session", async () => {
    await withRegistry(async ({ registry, workspace, sessionPath }) => {
        await registry.create({ id: "s", workspace, sessionPath, agentName: "crow", model: "chosen", effort: "low" });
        const stored = await SessionStore.open(sessionPath);
        expect(stored.modelSettings()).toMatchObject({ provider: "faux", model: "chosen", reasoningEffort: "low" });
    });
});

test("@core a reasoning effort the model does not publish fails the create and leaves no session behind", async () => {
    await withRegistry(async ({ registry, workspace, sessionPath }) => {
        await expect(registry.create({
            id: "s",
            workspace,
            sessionPath,
            agentName: "crow",
            model: "chosen",
            effort: "no-such-effort",
        })).rejects.toThrow('Effort "no-such-effort" is not available for chosen');
        expect(registry.find("s")).toBeUndefined();
        expect(registry.list()).toEqual([]);
        expect(existsSync(sessionPath)).toBe(false);
    });
});

test("@core a failed create keeps a chat folder that was already there, with its files", async () => {
    await withRegistry(async ({ registry, sessionPath }) => {
        const folder = `${sessionPath}.files`;
        await mkdir(folder, { recursive: true });
        await writeFile(join(folder, "keep.txt"), "mine");
        await expect(registry.create({
            id: "s",
            sessionPath,
            agentName: "no-such-agent",
        })).rejects.toThrow('Agent "no-such-agent" was not found.');
        expect(await Bun.file(join(folder, "keep.txt")).text()).toBe("mine");
    });
});

test("@core a failed create keeps an empty chat folder that was already there", async () => {
    await withRegistry(async ({ registry, sessionPath }) => {
        const folder = `${sessionPath}.files`;
        await mkdir(folder, { recursive: true });
        await expect(registry.create({
            id: "s",
            sessionPath,
            agentName: "no-such-agent",
        })).rejects.toThrow('Agent "no-such-agent" was not found.');
        expect(existsSync(folder)).toBe(true);
    });
});

test("@core a create refused by an existing session file leaves that file untouched", async () => {
    await withRegistry(async ({ registry, sessionPath }) => {
        await mkdir(join(sessionPath, ".."), { recursive: true });
        await writeFile(sessionPath, "existing transcript\n");
        await expect(registry.create({
            id: "s",
            sessionPath,
            workspace: join(sessionPath, ".."),
            agentName: "no-such-agent",
        })).rejects.toThrow();
        expect(await Bun.file(sessionPath).text()).toBe("existing transcript\n");
    });
});

const BACKSTAGE: AgentDefinition = { name: "backstage", instructions: "Extension only.", hidden: true };

test("@core a hidden agent is left out of every agent list", async () => {
    await withRegistry(async ({ registry, workspace, sessionPath }) => {
        await registry.create({ id: "s", workspace, sessionPath });
        const names = (await registry.listAgentsFor("s")).agents.map((agent) => agent.name);
        expect(names).toContain("crow");
        expect(names).not.toContain("backstage");
        const fresh = (await registry.listNewSessionAgents(workspace)).agents.map((agent) => agent.name);
        expect(fresh).not.toContain("backstage");
    }, [CROW, BACKSTAGE]);
});

test("@core a user selection cannot switch a session to a hidden agent", async () => {
    await withRegistry(async ({ registry, workspace, sessionPath }) => {
        await registry.create({ id: "s", workspace, sessionPath });
        expect(await registry.selectAgentFor("s", "backstage")).toBeUndefined();
        expect((await registry.listAgentsFor("s")).selected).toBe("default");
    }, [CROW, BACKSTAGE]);
});

test("@core the host can start a session on a hidden agent", async () => {
    await withRegistry(async ({ registry, workspace, sessionPath }) => {
        await registry.create({ id: "s", workspace, sessionPath, agentName: "backstage" });
        const stored = await SessionStore.open(sessionPath);
        expect(stored.selectedAgent()?.name).toBe("backstage");
    }, [CROW, BACKSTAGE]);
});

test("@core a project session can select only the hidden agent of its own role", async () => {
    const thread: AgentDefinition = { name: "thread", instructions: "Thread.", hidden: true };
    const coordinator: AgentDefinition = { name: "coordinator", instructions: "Coordinate.", hidden: true };
    await withRegistry(async ({ registry, workspace, sessionPath }) => {
        await registry.create({ id: "s", workspace, sessionPath, projectRole: "thread" });
        expect(await registry.selectAgentFor("s", "coordinator")).toBeUndefined();
        expect((await registry.selectAgentFor("s", "thread"))?.name).toBe("thread");
    }, [CROW, thread, coordinator]);
});
