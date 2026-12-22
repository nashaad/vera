import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { readToolSettings, setToolLoading } from "../../clients/desktop/src/tool-settings-requests.ts";
import { loadVeraConfig, updateVeraConfigDefaults } from "../../src/config.ts";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { TOOL_SETTINGS_MAX_TOOLS } from "../../src/host/agent-registry/tool-settings-list.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import type { ToolSettings, ToolSettingsTool } from "../../src/host/tool-settings.ts";
import { configuredTurnPolicy } from "../../src/turn-policy.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";
import { PROBE_TOOLS, probeTool, toolOfferSession } from "../support/tool-offer-session.ts";

const MCP = fileURLToPath(new URL("../../extensions/mcp", import.meta.url));
const SERVER = fileURLToPath(new URL("../extensions/fixtures/mcp-reconnect-server.ts", import.meta.url));

function toolsByName(settings: ToolSettings): Map<string, ToolSettingsTool> {
    return new Map(settings.groups.flatMap((group) => group.tools).map((tool) => [tool.name, tool]));
}

function registryWith(options: Partial<ConstructorParameters<typeof AgentRegistry>[0]>): AgentRegistry {
    return new AgentRegistry({
        createAdapter: () => {
            throw new Error("Listing tools starts no session.");
        },
        model: "faux/test",
        approvalMode: "auto",
        ...options,
    });
}

test("@core the list reports each tool's state, reason and setting", async () => {
    const policy = configuredTurnPolicy({
        schema_version: 1,
        model: "stub/example-model",
        enabled_tools: ["off_probe"],
        tool_loading: {
            groups: { web: "off", "mcp:notes": "off", gone: "off" },
            tools: { bash: "off", missing_tool: "always" },
        },
    } as never);
    const registry = registryWith({
        extensionTools: [...PROBE_TOOLS, probeTool("plain_off_probe", { enabledByDefault: false, extensionId: "vera.arc" })],
        permissionRules: [{ name: "no-grep", when: { tool: "grep" }, then: "deny" }],
        readConfiguredTurnPolicy: () => policy,
        readMcpServerNames: () => ["notes", "constructor", "linear"],
    });
    try {
        const settings = await registry.readToolSettings();
        const tools = toolsByName(settings);
        expect(tools.get("read")).toMatchObject({ state: "always" });
        expect(tools.get("read")!.setting).toBeUndefined();
        expect(tools.get("read")!.estimatedTokens).toBeGreaterThan(0);
        expect(tools.get("bash")).toMatchObject({ state: "off", reason: "turned_off", setting: "off" });
        expect(tools.get("grep")).toMatchObject({ state: "off", reason: "denied_by_rule" });
        expect(tools.get("off_probe")).toMatchObject({ state: "always", setting: "always" });
        expect(tools.get("plain_off_probe")).toMatchObject({ state: "off", reason: "ships_off" });
        expect(tools.get("restricted_probe")).toMatchObject({ state: "off", reason: "agent_restriction" });

        const group = (key: string) => settings.groups.find((candidate) => candidate.key === key)!;
        expect(group("web")).toMatchObject({ kind: "core", connected: true, setting: "off" });
        expect(group("vera.arc")).toMatchObject({ kind: "extension", name: "Arc", connected: true });
        expect(group("mcp:linear")).toMatchObject({ kind: "mcp", name: "linear", connected: true });
        expect(settings.groups.slice(-2)).toEqual([
            { key: "mcp:constructor", name: "constructor", kind: "mcp", connected: false, canBeOnDemand: true, tools: [] },
            { key: "mcp:notes", name: "notes", kind: "mcp", connected: false, canBeOnDemand: true, setting: "off", tools: [] },
        ]);
        expect(settings.unknown).toEqual([
            { kind: "group", name: "gone", setting: "off" },
            { kind: "tool", name: "missing_tool", setting: "always" },
        ]);
        expect(settings.toolsOmitted).toBe(0);
    } finally {
        await registry.close();
    }
});

test("@core a group reports whether it can be set to on demand", async () => {
    const registry = registryWith({
        extensionTools: [probeTool("arc_probe", { extensionId: "vera.arc" })],
        readMcpServerNames: () => ["notes"],
    });
    try {
        const settings = await registry.readToolSettings();
        const group = (key: string) => settings.groups.find((candidate) => candidate.key === key)!;
        expect(group("web")).toMatchObject({ canBeOnDemand: false });
        expect(group("vera.arc")).toMatchObject({ canBeOnDemand: true });
        expect(group("mcp:notes")).toMatchObject({ canBeOnDemand: true, connected: false });
    } finally {
        await registry.close();
    }
});

test("@core loaderTokens is absent when no tool is on demand", async () => {
    const registry = registryWith({ extensionTools: [probeTool("arc_probe", { extensionId: "vera.arc" })] });
    try {
        const settings = await registry.readToolSettings();
        expect(settings).not.toHaveProperty("loaderTokens");
    } finally {
        await registry.close();
    }
});

test("@core loaderTokens is the size of the loader tools when a group is on demand", async () => {
    const policy = configuredTurnPolicy({
        schema_version: 1,
        model: "stub/example-model",
        tool_loading: { groups: { "vera.arc": "on_demand" }, tools: {} },
    } as never);
    const registry = registryWith({
        extensionTools: [probeTool("arc_probe", { extensionId: "vera.arc" })],
        readConfiguredTurnPolicy: () => policy,
    });
    try {
        const settings = await registry.readToolSettings();
        expect(settings.loaderTokens).toBeGreaterThan(0);
        expect(toolsByName(settings).get("arc_probe")).toMatchObject({ state: "on_demand" });
    } finally {
        await registry.close();
    }
});

test("@core loaderTokens is absent when the only on-demand group is denied by a permission rule", async () => {
    const policy = configuredTurnPolicy({
        schema_version: 1,
        model: "stub/example-model",
        tool_loading: { groups: { "vera.arc": "on_demand" }, tools: {} },
    } as never);
    const registry = registryWith({
        extensionTools: [probeTool("arc_probe", { extensionId: "vera.arc" })],
        permissionRules: [{ name: "no-arc", when: { tool: "arc_probe" }, then: "deny" }],
        readConfiguredTurnPolicy: () => policy,
    });
    try {
        const settings = await registry.readToolSettings();
        expect(toolsByName(settings).get("arc_probe")).toMatchObject({ state: "off", reason: "denied_by_rule" });
        expect(settings).not.toHaveProperty("loaderTokens");
    } finally {
        await registry.close();
    }
});

test("@core an on_demand entry is listed as it applies, and refused where it cannot apply", async () => {
    const policy = configuredTurnPolicy({
        schema_version: 1,
        model: "stub/example-model",
        tool_loading: { groups: { "vera.arc": "on_demand", web: "on_demand" }, tools: {} },
    } as never);
    const saved: unknown[] = [];
    const registry = registryWith({
        extensionTools: [probeTool("arc_probe", { extensionId: "vera.arc" })],
        readConfiguredTurnPolicy: () => policy,
        updateOverrides: async (patch) => {
            saved.push(patch);
        },
    });
    try {
        const settings = await registry.readToolSettings();
        const tools = toolsByName(settings);
        const group = (key: string) => settings.groups.find((candidate) => candidate.key === key)!;
        expect(tools.get("arc_probe")).toMatchObject({ state: "on_demand" });
        expect(group("vera.arc")).toMatchObject({ setting: "on_demand" });
        expect(group("web")).toMatchObject({ setting: "always" });
        expect(tools.get("web_fetch")).toMatchObject({ state: "always" });

        await expect(registry.updateHostOverrides({ toolLoading: { groups: { web: "on_demand" } } }))
            .rejects.toThrow("The web group cannot be loaded on demand.");
        await expect(registry.updateHostOverrides({ toolLoading: { tools: { read: "on_demand" } } }))
            .rejects.toThrow("The read tool cannot be loaded on demand.");
        expect(saved).toEqual([]);
        await registry.updateHostOverrides({ toolLoading: { tools: { arc_probe: "on_demand" } } });
        expect(saved).toHaveLength(1);
    } finally {
        await registry.close();
    }
});

test("the list stops at its limit and counts the rest", async () => {
    const extensionTools = Array.from({ length: TOOL_SETTINGS_MAX_TOOLS }, (_, index) =>
        probeTool(`bulk_${index}`, { extensionId: "example.bulk" }));
    const registry = registryWith({ extensionTools });
    try {
        const settings = await registry.readToolSettings();
        const listed = toolsByName(settings).size;
        expect(listed).toBe(TOOL_SETTINGS_MAX_TOOLS);
        expect(settings.toolsOmitted).toBeGreaterThan(0);
        expect(settings.unknown).toEqual([]);
    } finally {
        await registry.close();
    }
});

test("@core a save changes the list and new sessions, not the session already open", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-tool-settings-open-"));
    const path = join(home, "config.json");
    await writeFile(path, JSON.stringify({ schema_version: 1, model: "stub/example-model" }));
    const session = await toolOfferSession({
        readConfiguredTurnPolicy: () => configuredTurnPolicy(loadVeraConfig({ path })),
    });
    const names = async (): Promise<string[]> => (await session.offered()).map((tool) => tool.name);
    try {
        const before = await names();
        expect(before).toContain("bash");
        updateVeraConfigDefaults({ tool_loading: { tools: { bash: "off" } } }, { path });
        expect(toolsByName(await session.registry.readToolSettings()).get("bash")).toMatchObject({ state: "off" });
        expect(await names()).toEqual(before);
    } finally {
        await session.close();
        await rm(home, { recursive: true, force: true });
    }
});

// The request goes to a session worker, which holds no MCP, Arc or browser tools of its own.
socketAndLoopbackTest("@core with session workers and no session, the list and a save are answered by the host", async () => {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "tools-"));
    const previousHome = process.env.VERA_HOME;
    const previousWorkers = process.env.VERA_WORKER_EXTENSIONS;
    process.env.VERA_HOME = home;
    process.env.VERA_WORKER_EXTENSIONS = "1";
    const configPath = join(home, "config.json");
    await writeFile(configPath, JSON.stringify({
        schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "ask", curated_models_url: "",
        providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:9/v1", credential: "none" } },
        extensions: [{ path: MCP, enabled: true, config: { servers: {
            fixture: { command: [process.execPath, SERVER], env: { MCP_RECONNECT_FIXTURE: home } },
            broken: { command: [join(home, "no-such-server")] },
        } } }],
    }));
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    try {
        const webRoot = join(home, "web");
        mkdirSync(webRoot);
        await Promise.all(["index.html", "main.js", "styles.css"].map((name) => writeFile(join(webRoot, name), "")));
        host = await startResidentHost({
            home, webRoot, processWorker: true, processWorkerCount: 1, skipStartupDiscovery: true,
            config: loadVeraConfig({ path: configPath }),
        });
        for (const socket of [host.server.socketPath, join(home, "runtime", "w0.sock")]) {
            const settings = await readToolSettings(socket);
            const group = (key: string) => settings.groups.find((candidate) => candidate.key === key);
            expect(group("mcp:fixture")).toMatchObject({ kind: "mcp", connected: true });
            expect(group("mcp:fixture")!.tools.length).toBeGreaterThan(0);
            expect(group("mcp:broken")).toMatchObject({ connected: false, tools: [] });
            expect(group("vera.arc")!.tools.length).toBeGreaterThan(0);
            expect(group("vera.builtin-browser")!.tools.length).toBeGreaterThan(0);
        }

        const after = await setToolLoading(join(home, "runtime", "w0.sock"), {
            groups: { "mcp:fixture": "off" },
            tools: { read: "off" },
        });
        if (after === undefined) throw new Error("The list was not read after the save");
        expect(after.groups.find((group) => group.key === "mcp:fixture")).toMatchObject({ setting: "off" });
        expect(after.groups.find((group) => group.key === "mcp:fixture")!.tools[0]).toMatchObject({ reason: "turned_off" });
        expect(toolsByName(after).get("read")).toMatchObject({ state: "off", setting: "off" });
        expect(JSON.parse(await readFile(configPath, "utf8")).tool_loading)
            .toEqual({ groups: { "mcp:fixture": "off" }, tools: { read: "off" } });
        expect(host.registry.agents.size).toBe(0);
    } finally {
        await host?.close();
        if (previousWorkers === undefined) delete process.env.VERA_WORKER_EXTENSIONS;
        else process.env.VERA_WORKER_EXTENSIONS = previousWorkers;
        process.env.VERA_HOME = previousHome ?? process.env.VERA_TEST_HOME!;
        await rm(home, { recursive: true, force: true });
    }
}, 30_000);
