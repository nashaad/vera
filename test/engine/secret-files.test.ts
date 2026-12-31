import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadRepoInstructions } from "../../src/engine/repo-instructions.ts";
import { loadRules, repoRulesDir } from "../../src/engine/rules.ts";

let root: string;
let workspace: string;

beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "vera-secret-files-")));
    workspace = join(root, "ship");
    await mkdir(join(workspace, ".vera", "rules"), { recursive: true });
    await writeFile(join(root, "id_rsa"), "buried treasure\n");
    await writeFile(join(root, "shared.md"), "Feed the crow.\n");
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

test("an instruction file linked to a secret file is not loaded", async () => {
    await symlink(join(root, "id_rsa"), join(workspace, "AGENTS.md"));
    const loaded = await loadRepoInstructions(workspace);
    expect(loaded.files).toEqual([]);
    expect(loaded.warnings.join()).toContain("holds secrets");
});

test("an instruction file linked to an ordinary file still loads", async () => {
    await symlink(join(root, "shared.md"), join(workspace, "AGENTS.md"));
    const loaded = await loadRepoInstructions(workspace);
    expect(loaded.files.map((file) => file.content)).toEqual(["Feed the crow.\n"]);
});

test("a rule linked to a secret file is skipped", async () => {
    await symlink(join(root, "id_rsa"), join(workspace, ".vera", "rules", "crow.md"));
    await symlink(join(root, "shared.md"), join(workspace, ".vera", "rules", "nest.md"));
    const loaded = JSON.stringify(await loadRules({ user: join(root, "none"), repo: repoRulesDir(workspace) }));
    expect(loaded).toContain("holds secrets");
    expect(loaded).toContain("Feed the crow.");
    expect(loaded).not.toContain("buried treasure");
});
