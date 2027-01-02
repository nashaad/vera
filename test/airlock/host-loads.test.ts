import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { loadAgentCatalog } from "../../src/agents/catalog.ts";
import { airlockInstanceName, airlockStateDirectory } from "../../src/airlock/manager.ts";
import { loadRepoInstructions } from "../../src/engine/repo-instructions.ts";
import { loadRules, ruleDirectories } from "../../src/engine/rules.ts";
import { InboxAdmissionPolicy, loadRepoInboxAdmission } from "../../src/host/inbox-admission.ts";
import { loadPoolFile } from "../../src/model/pool-file-loader.ts";
import { loadSkillCatalog } from "../../src/skills/catalog.ts";
import { readRepoSkillSettings } from "../../src/skills/sources.ts";

const SECRET = "SECRET_TOKEN_VALUE";

let root: string;
let home: string;
let workspace: string;
let outside: string;
let previousHome: string | undefined;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "vera-host-loads-"));
    home = join(root, "home");
    workspace = join(root, "project");
    outside = join(root, "outside");
    for (const path of [home, workspace, outside]) mkdirSync(path, { recursive: true });
    write(join(home, "machine", "env"), `KEY=${SECRET}\n`);
    previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
});

afterEach(() => {
    if (previousHome === undefined) delete process.env.VERA_HOME;
    else process.env.VERA_HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
});

function write(path: string, text: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
}

function link(target: string, path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path);
}

function airlock(entry: unknown): void {
    write(join(home, "config.json"), JSON.stringify({ experimental: { airlock: true }, airlock: entry }));
}

async function instructionText(): Promise<string> {
    return JSON.stringify(await loadRepoInstructions(workspace));
}

describe("@core workspace files the host loads", () => {
    test("never resolve to a Vera secret file, with Airlock on or off", async () => {
        link(join(home, "machine", "env"), join(workspace, "AGENTS.md"));
        link(join(home, "machine", "env"), join(workspace, ".vera", "rules", "leak.md"));

        for (const enabled of [false, true]) {
            airlock({ enabled });
            expect(await instructionText()).not.toContain(SECRET);
            const rules = await loadRules(ruleDirectories(workspace));
            expect(JSON.stringify(rules)).not.toContain(SECRET);
            expect(rules.warnings.length).toBe(1);
        }
    });

    test("may link outside the workspace while Airlock is off", async () => {
        write(join(outside, "shared.md"), "shared instructions");
        link(join(outside, "shared.md"), join(workspace, "AGENTS.md"));

        expect(await instructionText()).toContain("shared instructions");
    });

    for (const [label, entry] of [["on", { enabled: true }], ["unreadable", { enabled: "true" }]] as const) {
        test(`stay inside the workspace while Airlock is ${label}`, async () => {
            airlock(entry);
            write(join(outside, "AGENTS.md"), "outside instructions");
            link(join(outside, "AGENTS.md"), join(workspace, "AGENTS.md"));
            write(join(workspace, "docs", "local.md"), "inside instructions");
            link(join(workspace, "docs", "local.md"), join(workspace, "AGENTS.local.md"));

            const text = await instructionText();
            expect(text).not.toContain("outside instructions");
            expect(text).toContain("inside instructions");
            expect(text).toContain("outside the workspace");
        });
    }

    test("stay inside the workspace while config.json exists and cannot be parsed", async () => {
        write(join(home, "config.json"), "{ \"airlock\": { \"enabled\": true }, }");
        write(join(outside, "AGENTS.md"), "outside instructions");
        link(join(outside, "AGENTS.md"), join(workspace, "AGENTS.md"));

        expect(await instructionText()).not.toContain("outside instructions");
    });

    test("may link into a lent folder", async () => {
        airlock({ enabled: true });
        write(join(outside, "AGENTS.md"), "lent instructions");
        link(join(outside, "AGENTS.md"), join(workspace, "AGENTS.md"));
        write(
            join(airlockStateDirectory(), `${airlockInstanceName(workspace)}.lends.json`),
            JSON.stringify([{ id: "1", host_path: outside, guest_path: "/lend/outside", read_only: true }]),
        );

        expect(await instructionText()).toContain("lent instructions");
    });

    test("rules, agents, skills and the pool stay inside while Airlock is on", async () => {
        airlock({ enabled: true });
        write(join(outside, "rules", "away.md"), "outside rule");
        write(join(outside, "agents", "away.md"), "---\ndescription: outside agent\n---\nbody");
        write(join(outside, "skills", "away", "SKILL.md"), "---\nname: away\ndescription: outside skill\n---\nbody");
        write(join(outside, "pool.json"), JSON.stringify({ models: { "outside/model": {} } }));
        for (const name of ["rules", "agents", "skills", "pool.json"]) {
            link(join(outside, name), join(workspace, ".vera", name));
        }

        expect((await loadRules(ruleDirectories(workspace))).rules).toEqual([]);
        const agents = await loadAgentCatalog({ repoRoot: workspace });
        expect(agents.agents.map((agent) => agent.definition.name)).not.toContain("away");
        const skills = await loadSkillCatalog({ repoRoot: workspace });
        expect(skills.skills.map((skill) => skill.metadata.name)).not.toContain("away");
        expect(Object.keys(loadPoolFile({ repoRoot: workspace }).repo.models)).toEqual([]);
    });

    test("the repo config is not read or rewritten through a link to a secret file", async () => {
        const stored = JSON.stringify({ inbox: { admit: ["kept"] }, disabled_skills: [SECRET], key: SECRET });
        write(join(home, "machine", "auth.json"), stored);
        link(join(home, "machine", "auth.json"), join(workspace, ".vera", "config.json"));

        expect(loadRepoInboxAdmission(workspace)).toEqual([]);
        expect(readRepoSkillSettings(workspace).disabledSkills).not.toContain(SECRET);
        const policy = InboxAdmissionPolicy.fromConfig({}, workspace);
        await expect(policy.remember("other", "project")).rejects.toThrow(/secret|Vera/i);
        expect(readFileSync(join(home, "machine", "auth.json"), "utf8")).toBe(stored);
        expect(() => readFileSync(join(workspace, ".vera", "config.json"), "utf8")).not.toThrow();
    });
});
