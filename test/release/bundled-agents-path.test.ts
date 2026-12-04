import { expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { copyRuntimeEntries } from "../../src/release/assemble.ts";

test("release runtime copies bundled agents beside bundled skills", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-release-path-"));
    try {
        const source = join(root, "source");
        const release = join(root, "release with spaces");
        for (const directory of [
            "clients", "config", "docs", "extensions", "packages/notes/src",
            "packages/markdown-editor/src", "src/agents/bundled", "src/skills/bundled",
        ]) {
            await mkdir(join(source, directory), { recursive: true });
        }
        for (const file of [
            "index.ts", "package.json", "tsconfig.json", "bunfig.toml",
            "packages/notes/package.json", "packages/notes/LICENSE",
            "packages/markdown-editor/package.json", "packages/markdown-editor/LICENSE",
        ]) {
            await writeFile(join(source, file), "");
        }
        await writeFile(join(source, "src/agents/bundled/explorer.md"), "agent definition");
        await writeFile(join(source, "src/skills/bundled/skill.md"), "skill definition");
        const arc = join(import.meta.dir, "../../src/skills/bundled/arc");
        await cp(arc, join(source, "src/skills/bundled/arc"), { recursive: true });

        copyRuntimeEntries(release, source);

        expect(await readFile(join(release, "src/agents/bundled/explorer.md"), "utf8"))
            .toBe("agent definition");
        expect(await readFile(join(release, "src/skills/bundled/skill.md"), "utf8"))
            .toBe("skill definition");
        expect(await readFile(join(release, "src/skills/bundled/arc/SKILL.md"), "utf8"))
            .toBe(await readFile(join(arc, "SKILL.md"), "utf8"));
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("compiled catalog reads bundled definitions beside the executable", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-compiled-agents-"));
    try {
        const release = join(root, "release with spaces");
        const bundled = join(release, "src", "agents", "bundled");
        const entrypoint = join(root, "catalog.ts");
        const executable = join(release, "vera-bin");
        await mkdir(join(release, "src", "agents"), { recursive: true });
        await cp(join(import.meta.dir, "../../src/agents/bundled"), bundled, { recursive: true });
        await writeFile(entrypoint, `
import { bundledAgentDirectory, loadAgentCatalog } from ${JSON.stringify(join(import.meta.dir, "../../src/agents/catalog.ts"))};
const catalog = await loadAgentCatalog({
    userDirectory: ${JSON.stringify(join(root, "user"))},
    pluginRoots: [],
    permissionModes: ["readonly", "ask", "auto", "full_access"],
    interactive: true,
});
console.log(JSON.stringify({ directory: bundledAgentDirectory(), names: catalog.agents.map((agent) => agent.definition.name), notices: catalog.notices }));
`);
        const result = await Bun.build({ entrypoints: [entrypoint], target: "bun", compile: { outfile: executable } });
        expect(result.success).toBe(true);
        const run = Bun.spawnSync([executable], { stdout: "pipe", stderr: "pipe" });
        expect(run.exitCode).toBe(0);
        expect(JSON.parse(run.stdout.toString())).toEqual({
            directory: bundled,
            names: ["chat", "default", "explorer", "help"],
            notices: [],
        });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}, 30_000);
