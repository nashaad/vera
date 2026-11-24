import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bundledSkillDirectory, findSkill, loadSkillCatalog } from "../../src/skills/catalog.ts";
import { invocationRefusal } from "../../src/skills/invocation-gate.ts";
import { parseSkillSource } from "../../src/skills/package.ts";

test("create-skill is bundled and requires an explicit invocation", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-create-skill-"));
    try {
        const catalog = await loadSkillCatalog({
            projectRoot: root,
            userDirectory: join(root, "skills"),
            disabledSkills: [],
            extensionRoots: [],
            pluginRoots: [],
        });
        const skill = findSkill(catalog, "create-skill");
        expect(catalog.warnings).toEqual([]);
        expect(skill?.scope).toBe("system");
        expect(skill?.metadata.disableModelInvocation).toBe(true);
        if (skill === undefined) throw new Error("Missing create-skill skill");
        expect(invocationRefusal(skill.metadata, false)).toBeDefined();
        expect(invocationRefusal(skill.metadata, true, "create-skill")).toBeDefined();
        expect(invocationRefusal(skill.metadata, false, "create-skill")).toBeUndefined();
        expect(skill.instructions).toContain("references/format.md");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("the bundled format example parses as a skill", async () => {
    const reference = await readFile(join(bundledSkillDirectory(), "create-skill", "references", "format.md"), "utf8");
    const example = /```markdown\n([\s\S]*?)\n```/.exec(reference)?.[1];
    expect(example).toBeDefined();
    const parsed = parseSkillSource(example!);
    expect(parsed.metadata.name).toBe("loot-ledger");
    expect(parsed.metadata.disableModelInvocation).toBe(true);
    expect(parsed.metadata.description).toContain("loot: use");
});
