import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadSkillContribution, renderSkillCatalog } from "../../src/skills/contribution.ts";
import type { SkillCatalog } from "../../src/skills/catalog.ts";

test("the catalog exposes metadata and paths without loading instructions", () => {
    const content = renderSkillCatalog(catalog([
        skill("consult", "Compare two independent answers."),
    ]));

    expect(content).toContain("consult: Compare two independent answers.");
    expect(content).toContain("/skills/consult/SKILL.md");
    expect(content).toContain("read that skill's SKILL.md");
    expect(content).not.toContain("SECRET BODY");
});

test("a disable-model-invocation skill is marked invoke-only in the catalog", () => {
    const content = renderSkillCatalog(catalog([
        skill("deploy", "Deploy an approved release.", true),
    ]));

    expect(content).toContain(
        "deploy: Deploy an approved release. (/skills/deploy/SKILL.md) [invoke-only: use only if the user explicitly names this skill or its command]",
    );
});

test("a large catalog is bounded and reports omitted skills", () => {
    const skills = Array.from({ length: 200 }, (_, index) =>
        skill(`skill-${index}`, "x".repeat(100))
    );
    const content = renderSkillCatalog(catalog(skills));

    expect(content.length).toBeLessThanOrEqual(8_100);
    expect(content).toContain("additional skill(s) omitted");
});

test("plugin warnings stay out of the prompt catalog", () => {
    const content = renderSkillCatalog({
        ...catalog([skill("consult", "Compare two independent answers.")]),
        pluginWarnings: [
            "Plugins: Plugin registry at /home/.vera/machine/plugins.json is not valid JSON",
        ],
    });

    expect(content).not.toContain("plugins.json");
    expect(content).not.toContain("Plugins:");
});

test("a repo skill directory warning keeps its model-facing scope text", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-skill-warning-"));
    const previous = process.env.VERA_HOME;
    try {
        const repoRoot = join(root, "repo");
        mkdirSync(join(repoRoot, ".vera"), { recursive: true });
        writeFileSync(join(repoRoot, ".vera", "skills"), "not a directory");
        process.env.VERA_HOME = join(root, "home");

        const contributions = await loadSkillContribution(repoRoot);

        expect(contributions).toHaveLength(1);
        expect(contributions[0]?.content).toContain("project skill directory could not be read:");
        expect(contributions[0]?.content).not.toContain("repo skill directory could not be read:");
    } finally {
        if (previous === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previous;
        rmSync(root, { recursive: true, force: true });
    }
});

function catalog(skills: SkillCatalog["skills"]): SkillCatalog {
    return { skills, disabledSkills: [], warnings: [], pluginWarnings: [] };
}

function skill(
    name: string,
    description: string,
    disableModelInvocation = false,
): SkillCatalog["skills"][number] {
    return {
        directory: `/skills/${name}`,
        skillPath: `/skills/${name}/SKILL.md`,
        scope: "user",
        metadata: { name, description, disableModelInvocation, extra: {} },
        instructions: "SECRET BODY",
    };
}
