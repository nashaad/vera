import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareSkillsFolder } from "../../clients/desktop/src/skills-folder.ts";

test("skills folder creation stays at the requested scope", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-skills-folder-"));
    try {
        const home = join(root, "home");
        const project = join(root, "project");
        await mkdir(home);
        await mkdir(project);
        const other = join(root, "other");
        await mkdir(other);
        expect(await prepareSkillsFolder(home, "home", other)).toBe(join(home, "skills"));
        expect(await readdir(home)).toEqual(["skills"]);
        expect(await readdir(other)).toEqual([]);
        expect(await prepareSkillsFolder(home, "folder", project)).toBe(join(project, ".vera", "skills"));
        expect(await readdir(project)).toEqual([".vera"]);
        expect(await readdir(join(project, ".vera"))).toEqual(["skills"]);
        expect(await readdir(join(project, ".vera", "skills"))).toEqual([]);
        expect((await stat(join(project, ".vera", "skills"))).isDirectory()).toBe(true);
        expect(await prepareSkillsFolder(home, "folder", project)).toBe(join(project, ".vera", "skills"));
        expect(await prepareSkillsFolder(home, "other", project)).toBeUndefined();
        expect(await prepareSkillsFolder(home, "folder", undefined)).toBeUndefined();
        expect(await prepareSkillsFolder(home, "folder", "relative")).toBeUndefined();
        expect(await prepareSkillsFolder(home, "folder", `${project}\0bad`)).toBeUndefined();
        expect(await prepareSkillsFolder(home, "folder", `${project}/../project`)).toBeUndefined();
        expect(await prepareSkillsFolder(home, "folder", join(root, "missing"))).toBeUndefined();
        expect((await readdir(root)).sort()).toEqual(["home", "other", "project"]);
        const linked = join(root, "linked");
        await mkdir(linked);
        await symlink(project, join(linked, ".vera"));
        expect(await prepareSkillsFolder(home, "folder", linked)).toBeUndefined();
        const blocked = join(root, "blocked");
        await mkdir(blocked);
        await writeFile(join(blocked, "skills"), "blocked");
        expect(await prepareSkillsFolder(blocked, "home", undefined)).toBeUndefined();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
