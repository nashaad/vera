import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseAgents } from "../../clients/ui/src/customize/wire.ts";
import { bundledAgentDirectory, findCatalogAgent, loadAgentCatalog } from "../../src/agents/catalog.ts";
import { DEFAULT_AGENT, parseAgentDefinition } from "../../src/agents/definition.ts";
import { BUILT_IN_PERMISSION_MODE_NAMES } from "../../src/engine/permissions.ts";
import { newSessionAgentsOf } from "../../src/host/agent-registry/select.ts";

const parseOptions = {
    permissionModes: BUILT_IN_PERMISSION_MODE_NAMES,
    interactive: true,
};

async function expectedDefinitions() {
    return JSON.parse(await readFile(join(import.meta.dir, "fixtures", "bundled-definitions.json"), "utf8"));
}

function definition(description: string): string {
    return `---\ndescription: ${description}\n---\n`;
}

test("@core bundled definitions parse and retain the included agent contract", async () => {
    const directory = bundledAgentDirectory();
    const files = (await readdir(directory)).sort();
    expect(files).toEqual(["chat.md", "default.md", "explorer.md", "help.md"]);
    const actual = await Promise.all(files.map(async (file) =>
        parseAgentDefinition(file.slice(0, -3), await readFile(join(directory, file), "utf8"), parseOptions)));
    expect(actual).toEqual(await expectedDefinitions());
    expect(actual.find((agent) => agent.name === "default")).toEqual(DEFAULT_AGENT);
});

test("@core catalog loads bundled definitions as non-writable system agents", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-bundled-agents-"));
    try {
        const catalog = await loadAgentCatalog({
            ...parseOptions,
            userDirectory: join(root, "user"),
            pluginRoots: [],
        });
        expect(catalog.notices).toEqual([]);
        expect(catalog.agents.map((agent) => agent.definition)).toEqual(await expectedDefinitions());
        const listing = newSessionAgentsOf(catalog);
        const decoded = parseAgents(listing.agents);
        expect(decoded.map((agent) => [agent.name, agent.scope, agent.writable])).toEqual([
            ["chat", "system", false],
            ["default", "system", false],
            ["explorer", "system", false],
            ["help", "system", false],
        ]);
        for (const agent of catalog.agents) {
            expect(agent.scope).toBe("system");
            expect(agent.writable).toBe(false);
            expect(agent.path).toBe(join(bundledAgentDirectory(), `${agent.definition.name}.md`));
        }
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core the default fallback remains available when its bundled file is missing or invalid", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-agent-fallback-"));
    try {
        const systemDirectory = join(root, "system");
        const options = {
            ...parseOptions,
            systemDirectory,
            userDirectory: join(root, "user"),
            pluginRoots: [],
        };
        const missing = await loadAgentCatalog(options);
        expect(missing.agents).toEqual([{ definition: DEFAULT_AGENT, scope: "system", writable: false }]);
        expect(missing.notices).toEqual([]);

        await mkdir(systemDirectory);
        await writeFile(join(systemDirectory, "default.md"), "---\nwidgets: 1\n---\n");
        const invalid = await loadAgentCatalog(options);
        expect(invalid.agents).toEqual([{ definition: DEFAULT_AGENT, scope: "system", writable: false }]);
        expect(invalid.notices).toEqual([expect.stringContaining("default.md: Agent default has an unknown key: widgets")]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core registered extensions emit a notice when they shadow a system agent", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-agent-extension-shadow-"));
    try {
        const extensionExplorer = { name: "explorer", description: "extension explorer", instructions: "" };
        const extensionAgent = { name: "extension-agent", description: "extension agent", instructions: "" };
        const catalog = await loadAgentCatalog({
            ...parseOptions,
            userDirectory: join(root, "user"),
            pluginRoots: [],
            registered: [extensionExplorer, extensionAgent],
        });
        expect(findCatalogAgent(catalog, "explorer")).toEqual({
            definition: extensionExplorer,
            scope: "extension",
            writable: false,
        });
        expect(findCatalogAgent(catalog, "extension-agent")).toEqual({
            definition: extensionAgent,
            scope: "extension",
            writable: false,
        });
        expect(catalog.notices).toEqual([
            "agent explorer: extension definition shadows the system one",
        ]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core extension, plugin, user and project agents shadow included definitions in order", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-agent-precedence-"));
    try {
        const plugin = join(root, "plugin");
        const userDirectory = join(root, "user");
        const projectRoot = join(root, "project");
        const projectDirectory = join(projectRoot, ".vera", "agents");
        await Promise.all([plugin, userDirectory, projectDirectory].map((directory) => mkdir(directory, { recursive: true })));
        await Promise.all([
            writeFile(join(plugin, "chat.md"), definition("plugin chat")),
            writeFile(join(plugin, "default.md"), definition("plugin default")),
            writeFile(join(userDirectory, "help.md"), definition("user help")),
            writeFile(join(userDirectory, "default.md"), definition("user default")),
            writeFile(join(projectDirectory, "explorer.md"), definition("project explorer")),
            writeFile(join(projectDirectory, "default.md"), definition("project default")),
        ]);
        const catalog = await loadAgentCatalog({
            ...parseOptions,
            projectRoot,
            userDirectory,
            pluginRoots: [{ plugin: "crow", path: plugin }],
            registered: [
                { name: "default", description: "extension default", instructions: "" },
                { name: "extension-agent", description: "extension agent", instructions: "" },
            ],
        });
        expect(findCatalogAgent(catalog, "chat")).toMatchObject({ scope: "plugin", writable: false, definition: { description: "plugin chat" } });
        expect(findCatalogAgent(catalog, "help")).toMatchObject({ scope: "user", writable: true, definition: { description: "user help" } });
        expect(findCatalogAgent(catalog, "explorer")).toMatchObject({ scope: "project", writable: true, definition: { description: "project explorer" } });
        expect(findCatalogAgent(catalog, "default")).toMatchObject({ scope: "project", writable: true, definition: { description: "project default" } });
        expect(findCatalogAgent(catalog, "extension-agent")).toMatchObject({ scope: "extension", writable: false });
        for (const notice of [
            "agent default: extension definition shadows the system one",
            "agent chat: plugin crow definition shadows the system one",
            "agent default: plugin crow definition shadows the extension one",
            "agent default: user definition shadows the plugin crow one",
            "agent help: user definition shadows the system one",
            "agent default: project definition shadows the user one",
            "agent explorer: project definition shadows the system one",
        ]) {
            expect(catalog.notices).toContain(notice);
        }
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
