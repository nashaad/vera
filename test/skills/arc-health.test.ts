import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CLI_COMMANDS } from "../../clients/cli/help.ts";
import {
    bundledSkillDirectory,
    findSkill,
    loadSkillCatalog,
} from "../../src/skills/catalog.ts";

const root = mkdtempSync(join(tmpdir(), "vera-arc-health-"));
const skillFile = join(bundledSkillDirectory(), "arc-health", "SKILL.md");

const shipped = await loadSkillCatalog({
    repoRoot: join(root, "repo"),
    userDirectory: join(root, "user"),
});

function frontMatterKeys(text: string): string[] {
    const [, header = ""] = text.split("---\n");
    return header.split("\n").flatMap((line) => {
        const key = /^([a-z-]+):/.exec(line);
        return key ? [key[1]!] : [];
    });
}

test("the arc-health skill is bundled as a system skill", () => {
    const skill = findSkill(shipped, "arc-health");
    expect(skill?.scope).toBe("system");
    expect(skill?.directory).toBe(join(bundledSkillDirectory(), "arc-health"));
});

test("the arc-health front matter has only name and description", () => {
    const text = readFileSync(skillFile, "utf8");
    expect(frontMatterKeys(text)).toEqual(["name", "description"]);
});

test("every vera arc health command the skill names has a CLI_COMMANDS row", () => {
    const text = readFileSync(skillFile, "utf8");
    const named = new Set([...text.matchAll(/vera arc health(?: [a-z]+)?/g)].map((match) => match[0]));
    expect(named.size).toBeGreaterThan(0);
    for (const command of named) {
        const listed = CLI_COMMANDS.some(
            (row) => row.usage === command || row.usage.startsWith(`${command} `),
        );
        expect([command, listed]).toEqual([command, true]);
    }
});
