import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { selectDevWorktree } from "../../scripts/dev-worktree.ts";

const created: string[] = [];

afterEach(() => {
    for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): void {
    const result = spawnSync("git", [
        "-c", "user.name=test",
        "-c", "user.email=test@example.com",
        "-c", "commit.gpgsign=false",
        ...args,
    ], { cwd, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

interface Fixture {
    readonly base: string;
    readonly repo: string;
}

function makeRepo(): Fixture {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "devwt-")));
    created.push(base);
    const repo = join(base, "vera");
    mkdirSync(repo);
    git(repo, ["init", "-q"]);
    git(repo, ["commit", "-q", "--allow-empty", "-m", "init"]);
    return { base, repo };
}

function addWorktree(fixture: Fixture, folder: string, branch: string | undefined): string {
    const path = join(fixture.base, "worktrees", folder);
    mkdirSync(join(fixture.base, "worktrees"), { recursive: true });
    if (branch === undefined) git(fixture.repo, ["worktree", "add", "-q", "--detach", path]);
    else git(fixture.repo, ["worktree", "add", "-q", "-b", branch, path]);
    return realpathSync(path);
}

function selectionError(
    args: readonly string[],
    cwd: string,
    command: "dev:desktop" | "dev:tui",
    platform?: NodeJS.Platform,
): string {
    try {
        selectDevWorktree(args, cwd, command, platform);
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    throw new Error("expected selectDevWorktree to throw");
}

function gitDirOf(worktree: string): string {
    const pointer = readFileSync(join(worktree, ".git"), "utf8");
    return pointer.replace(/^gitdir: /, "").trim();
}

test("a linked worktree selects itself and keeps every argument", () => {
    const fixture = makeRepo();
    const worktree = addWorktree(fixture, "devpick", "mbp-1318-dev-worktree-pick");

    const selection = selectDevWorktree(["--no-build", "notes", "--home-only"], worktree, "dev:desktop");

    expect(selection).toEqual({ root: worktree, args: ["--no-build", "notes", "--home-only"], named: false });
});

test("the main checkout selects a worktree by folder name and removes that argument", () => {
    const fixture = makeRepo();
    const worktree = addWorktree(fixture, "devpick", "mbp-1318-dev-worktree-pick");

    const selection = selectDevWorktree(["devpick", "--home-only"], fixture.repo, "dev:desktop");

    expect(selection).toEqual({ root: worktree, args: ["--home-only"], named: true });
});

test("the main checkout selects a worktree by branch name", () => {
    const fixture = makeRepo();
    const worktree = addWorktree(fixture, "devpick", "mbp-1318-dev-worktree-pick");

    const selection = selectDevWorktree(["mbp-1318-dev-worktree-pick", "--status"], fixture.repo, "dev:tui");

    expect(selection).toEqual({ root: worktree, args: ["--status"], named: true });
});

test("the main checkout selects a worktree by absolute path", () => {
    const fixture = makeRepo();
    const worktree = addWorktree(fixture, "devpick", "mbp-1318-dev-worktree-pick");

    const selection = selectDevWorktree([worktree, "--no-build"], fixture.repo, "dev:desktop");

    expect(selection).toEqual({ root: worktree, args: ["--no-build"], named: true });
});

test("the main checkout selects a worktree by relative path", () => {
    const fixture = makeRepo();
    const worktree = addWorktree(fixture, "devpick", "mbp-1318-dev-worktree-pick");

    const selection = selectDevWorktree(["../worktrees/devpick"], fixture.repo, "dev:desktop");

    expect(selection).toEqual({ root: worktree, args: [], named: true });
});

test("an unknown name lists the worktrees with a launch line each", () => {
    const fixture = makeRepo();
    const devpick = addWorktree(fixture, "devpick", "mbp-1318-dev-worktree-pick");
    const other = addWorktree(fixture, "arccards", "mbp-1300-arc-cards");

    const message = selectionError(["in"], fixture.repo, "dev:desktop");

    expect(message.split("\n")[0]).toBe('No worktree is named "in".');
    expect(message).toContain(`cd ${devpick} && bun run dev:desktop`);
    expect(message).toContain(`cd ${other} && bun run dev:desktop`);
    expect(message).toContain(`${fixture.repo} is the main checkout.`);
    expect(message.trimEnd().split("\n").at(-1)).toBe("Or name one: bun run dev:desktop <folder, branch or path>");
});

test("with no name the same list has no unknown-name line", () => {
    const fixture = makeRepo();
    addWorktree(fixture, "devpick", "mbp-1318-dev-worktree-pick");

    const message = selectionError(["--home-only"], fixture.repo, "dev:desktop");

    expect(message).not.toContain("No worktree is named");
    expect(message.split("\n")[0]).toBe(`${fixture.repo} is the main checkout. Start a trial from a worktree:`);
    expect(message).toContain("cd ");
});

test("worktrees are listed newest first by index modification time", () => {
    const fixture = makeRepo();
    const older = addWorktree(fixture, "older", "older-branch");
    const newer = addWorktree(fixture, "newer", "newer-branch");
    utimesSync(join(gitDirOf(older), "index"), new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
    utimesSync(join(gitDirOf(newer), "index"), new Date("2026-06-01T00:00:00Z"), new Date("2026-06-01T00:00:00Z"));

    const message = selectionError([], fixture.repo, "dev:desktop");

    expect(message.indexOf(`cd ${newer} `)).toBeGreaterThan(-1);
    expect(message.indexOf(`cd ${newer} `)).toBeLessThan(message.indexOf(`cd ${older} `));
});

test("more than twelve worktrees list twelve and count the rest", () => {
    const fixture = makeRepo();
    for (let index = 0; index < 14; index += 1) addWorktree(fixture, `wt-${index}`, `wt-branch-${index}`);

    const message = selectionError([], fixture.repo, "dev:desktop");
    const launchLines = message.split("\n").filter((line) => line.startsWith("  cd "));

    expect(launchLines).toHaveLength(12);
    expect(message).toContain("  and 2 more: git worktree list");
});

test("a path with a space is single-quoted", () => {
    const fixture = makeRepo();
    const spaced = addWorktree(fixture, "trial one", undefined);

    const message = selectionError([], fixture.repo, "dev:desktop");

    expect(message).toContain(`cd '${spaced}' && bun run dev:desktop`);
});

test("win32 prints a semicolon launch line with double quotes", () => {
    const fixture = makeRepo();
    const worktree = addWorktree(fixture, "devpick", "mbp-1318-dev-worktree-pick");

    const message = selectionError([], fixture.repo, "dev:tui", "win32");

    expect(message).toContain(`cd "${worktree}"; bun run dev:tui`);
});

test("no linked worktrees prints the create line", () => {
    const fixture = makeRepo();

    const message = selectionError([], fixture.repo, "dev:tui");

    expect(message).toContain("No linked worktrees. Create one with git worktree add.");
    expect(message).not.toContain("  cd ");
});

test("a folder name wins over another worktree's branch name", () => {
    const fixture = makeRepo();
    const byFolder = addWorktree(fixture, "bar", "foo");
    addWorktree(fixture, "foo", "bar");

    const selection = selectDevWorktree(["bar"], fixture.repo, "dev:tui");

    expect(selection.root).toBe(byFolder);
});

test("a folder name two worktrees share lists both and selects neither", () => {
    const fixture = makeRepo();
    const first = addWorktree(fixture, "same", "first");
    const secondPath = join(fixture.base, "other", "same");
    mkdirSync(join(fixture.base, "other"), { recursive: true });
    git(fixture.repo, ["worktree", "add", "-q", "-b", "second", secondPath]);
    const second = realpathSync(secondPath);

    const message = selectionError(["same"], fixture.repo, "dev:desktop");

    expect(message.split("\n")[0]).toBe('"same" names more than one worktree:');
    expect(message).toContain(`cd ${first} && bun run dev:desktop`);
    expect(message).toContain(`cd ${second} && bun run dev:desktop`);
});

test("a name after a flag still selects the worktree", () => {
    const fixture = makeRepo();
    const worktree = addWorktree(fixture, "devpick", "pick");

    const selection = selectDevWorktree(["--no-build", "devpick"], fixture.repo, "dev:desktop");

    expect(selection).toEqual({ root: worktree, args: ["--no-build"], named: true });
});

test("an empty argument is not read as a worktree name", () => {
    const fixture = makeRepo();
    addWorktree(fixture, "devpick", "pick");

    const message = selectionError([""], fixture.repo, "dev:tui");

    expect(message).not.toContain("No worktree is named");
    expect(message).toContain("is the main checkout");
});
