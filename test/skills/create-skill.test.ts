import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bundledSkillDirectory, findSkill, loadSkillCatalog } from "../../src/skills/catalog.ts";
import { decideSkillInvocation } from "../../src/skills/commands.ts";
import { renderSkillCatalog } from "../../src/skills/contribution.ts";
import { skillFileRefusal } from "../../src/skills/file-check.ts";
import { parseSkillSource } from "../../src/skills/package.ts";

test("@core create-skill is available in chat and by slash command when allowed", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-create-skill-"));
    try {
        const catalog = await loadSkillCatalog({
            repoRoot: root,
            userDirectory: join(root, "skills"),
            disabledSkills: [],
            extensionRoots: [],
            pluginRoots: [],
        });
        const skill = findSkill(catalog, "create-skill");
        expect(catalog.warnings).toEqual([]);
        expect(skill?.scope).toBe("system");
        if (skill === undefined) throw new Error("Missing create-skill skill");

        const check = { repoRoot: root, path: skill.skillPath, isSubagent: false };
        expect(await skillFileRefusal(check)).toBeUndefined();
        expect(await skillFileRefusal({ ...check, allowedSkills: [] })).toBeDefined();
        const command = await decideSkillInvocation({
            name: "create-skill",
            repoRoot: root,
            isSubagent: false,
        });
        expect(command.allowed).toBe(true);

        const listing = renderSkillCatalog(catalog)
            .split("\n")
            .find((line) => line.startsWith("- create-skill:"));
        expect(listing).toContain(skill.metadata.description);
        expect(listing).not.toContain("invoke-only");
        expect(skill.instructions).toContain("references/format.md");
        expect(skill.instructions).toContain(
            "Reply `/create-skill save` to save these files, or say what to change.",
        );
        expect(skill.instructions).toContain("Do not call `ask_user`");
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
    expect(parsed.metadata.disableModelInvocation).toBe(false);
    expect(parsed.instructions).toContain("references/exchange-rates.md");
    expect(parsed.metadata.description).toContain("loot: use");
});
