import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { buildPythonChild, pythonChildBuildConfig } from "../../scripts/build-python-child.ts";

const AGENT_FILES = ["chat.md", "default.md", "explorer.md", "help.md"];

test("@core Python child packages and resolves all bundled agents apart from skills", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-python-child-"));
    try {
        const output = join(root, "package with spaces", "_bun");
        const child = await buildPythonChild(output);
        const bundleDirectory = dirname(child);
        const agentsDirectory = join(bundleDirectory, "bundled-agents");
        const skillsDirectory = join(bundleDirectory, "bundled");
        expect((await readdir(agentsDirectory)).sort()).toEqual(AGENT_FILES);
        for (const name of AGENT_FILES) {
            expect(await readFile(join(agentsDirectory, name), "utf8"))
                .toBe(await readFile(join(import.meta.dir, "../../src/agents/bundled", name), "utf8"));
        }
        expect(await readdir(skillsDirectory)).toContain("create-agent");
        expect(await readdir(skillsDirectory)).toContain("vera-help");

        const entrypoint = join(root, "probe.ts");
        const probe = join(bundleDirectory, "probe.js");
        await writeFile(entrypoint, `
import ${JSON.stringify(join(import.meta.dir, "../../python/vera/_child.ts"))};
import { writeSync } from "node:fs";
import { bundledAgentDirectory, loadAgentCatalog } from ${JSON.stringify(join(import.meta.dir, "../../src/agents/catalog.ts"))};
import { Vera } from ${JSON.stringify(join(import.meta.dir, "../../src/sdk/agent.ts"))};
import { emptyUsage } from ${JSON.stringify(join(import.meta.dir, "../../src/model/types.ts"))};
import { FauxAdapter } from ${JSON.stringify(join(import.meta.dir, "../support/faux-adapter.ts"))};

const catalog = await loadAgentCatalog({
    userDirectory: ${JSON.stringify(join(root, "user"))},
    pluginRoots: [],
    permissionModes: ["readonly", "ask", "auto", "full_access"],
    interactive: false,
});
const prompts = [];
const offeredTools = [];
const vera = await Vera.create({
    workspace: ${JSON.stringify(root)},
    config: { schema_version: 1, provider: "faux", model: "reviewer", reasoning_effort: "high", approval_mode: "readonly" },
    createAdapter: () => {
        const scripted = new FauxAdapter([{
            role: "assistant", content: [{ type: "text", text: "ok" }],
            source: { provider: "faux", api: "test", model: "reviewer" },
            usage: emptyUsage(), stopReason: "stop",
        }]);
        return { stream(request) { prompts.push(request.systemPrompt); offeredTools.push(request.tools.map((tool) => tool.name)); return scripted.stream(request); } };
    },
});
const lookups = [];
try {
    for (const name of ["chat", "default", "explorer", "help", "not-an-agent"]) {
        try {
            const result = await vera.agent(name).run("Check the catalog");
            lookups.push({ outcome: result.outcome, text: result.text });
        } catch (error) {
            lookups.push(error instanceof Error ? error.message : String(error));
        }
    }
} finally {
    await vera.close();
}
writeSync(1, JSON.stringify({ directory: bundledAgentDirectory(), agents: catalog.agents, notices: catalog.notices, lookups, prompts, offeredTools }));
`);
        const result = await Bun.build({
            ...pythonChildBuildConfig(entrypoint, bundleDirectory),
            naming: "probe.js",
        });
        expect(result.success).toBe(true);
        const run = Bun.spawnSync({
            cmd: [process.execPath, probe],
            cwd: root,
            env: { ...process.env, VERA_HOME: join(root, "home"), TMPDIR: root },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
        });
        expect({ exitCode: run.exitCode, stderr: run.stderr.toString() }).toEqual({ exitCode: 0, stderr: "" });
        const actual = JSON.parse(run.stdout.toString());
        const definitions = JSON.parse(await readFile(join(import.meta.dir, "../agents/fixtures/bundled-definitions.json"), "utf8"));
        expect(actual.directory).toBe(agentsDirectory);
        expect(actual.notices).toEqual([]);
        expect(actual.agents).toEqual(definitions.map((definition: { name: string }) => ({
            definition,
            scope: "system",
            writable: false,
            path: join(agentsDirectory, `${definition.name}.md`),
        })));
        expect(actual.lookups.slice(0, 4)).toEqual(Array(4).fill({ outcome: "completed", text: "ok" }));
        expect(actual.lookups[4]).toBe("No agent named not-an-agent");
        expect(actual.prompts[2]).toContain(definitions[2].instructions);
        expect(actual.prompts[3]).toContain(definitions[3].instructions);
        expect(actual.offeredTools[3]).toEqual([]);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}, 30_000);
