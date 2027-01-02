import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { runGitTask } from "../../clients/shared/git-changes.ts";
import { readWorkspaceDiff } from "../../extensions/diff/model.ts";
import { collectReviewerPathFacts } from "../../src/engine/reviewer-path-facts.ts";
import { hostGit } from "../../src/airlock/host-git.ts";
import { airlockInstanceName } from "../../src/airlock/state-paths.ts";
import { gitOutput, gitRosterFacts } from "../../src/host/agent-registry/support.ts";

let root: string;
let home: string;
let workspace: string;
let marker: string;
let program: string;
let previousHome: string | undefined;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "vera-host-git-"));
    home = join(root, "home");
    workspace = join(root, "project");
    marker = join(root, "ran");
    program = join(root, "program");
    for (const path of [home, workspace]) mkdirSync(path);
    writeFileSync(program, `#!/bin/sh\necho ran >> '${marker}'\ncat\n`);
    chmodSync(program, 0o755);
    previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    writeFileSync(join(home, "config.json"), JSON.stringify({ experimental: { airlock: true }, airlock: { enabled: true } }));
});

afterEach(() => {
    if (previousHome === undefined) delete process.env.VERA_HOME;
    else process.env.VERA_HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
});

function git(folder: string, ...args: string[]): void {
    execFileSync("git", ["-C", folder, "-c", "user.name=Crow", "-c", "user.email=crow@example.com",
        "-c", "commit.gpgsign=false", ...args], { stdio: "ignore" });
}

// Commits one file, then leaves it modified so git has to look at its content.
function repository(folder: string): void {
    mkdirSync(folder, { recursive: true });
    git(folder, "init", "--quiet", "-b", "main");
    writeFileSync(join(folder, "file.txt"), "one\n");
    git(folder, "add", "file.txt");
    git(folder, "commit", "--quiet", "-m", "one");
    writeFileSync(join(folder, "file.txt"), "two\n");
}

// Everything a repository config can name that status and diff would run.
function plant(folder: string): void {
    git(folder, "config", "core.fsmonitor", program);
    git(folder, "config", "core.hooksPath", join(root, "hooks"));
    git(folder, "config", "filter.a=b.clean", program);
    git(folder, "config", "filter.a=b.required", "true");
    git(folder, "config", "filter.long.process", program);
    git(folder, "config", "diff.external", program);
    writeFileSync(join(folder, ".gitattributes"), "file.txt filter=a=b\nother.txt filter=long\n");
    mkdirSync(join(root, "hooks"), { recursive: true });
    writeFileSync(join(root, "hooks", "post-index-change"), `#!/bin/sh\necho ran >> '${marker}'\n`);
    chmodSync(join(root, "hooks", "post-index-change"), 0o755);
}

async function readEverywhere(): Promise<void> {
    expect(gitRosterFacts(workspace).changed_files).toContain("file.txt");
    const diff = await readWorkspaceDiff(workspace, new AbortController().signal);
    expect(diff.files.map((file) => file.path)).toContain("file.txt");
    expect((await runGitTask({ kind: "state", folder: workspace })).ok).toBe(true);
}

describe("@core git commands the host runs while Airlock is on", () => {
    test("run nothing named by the workspace config", async () => {
        repository(workspace);
        plant(workspace);

        await readEverywhere();

        expect(existsSync(marker)).toBe(false);
    });

    test("run nothing named by a nested repository", async () => {
        repository(workspace);
        const nested = join(workspace, "nested");
        repository(nested);
        git(workspace, "add", "nested");
        git(workspace, "commit", "--quiet", "-m", "nested");
        appendFileSync(join(nested, "file.txt"), "three\n");
        plant(nested);

        await readEverywhere();

        expect(existsSync(marker)).toBe(false);
    });

    // A large-file filter the person set up runs commands the repository's own config names.
    test("run no filter the person's global config defines", async () => {
        const previous = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM };
        process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
        process.env.GIT_CONFIG_NOSYSTEM = "1";
        try {
            writeFileSync(join(root, "gitconfig"),
                `[filter "lfs"]\n\tclean = ${program}\n\tsmudge = ${program}\n\trequired = true\n`
                + `[filter "long"]\n\tprocess = ${program}\n`);
            repository(workspace);
            const nested = join(workspace, "nested");
            repository(nested);
            for (const folder of [workspace, nested]) {
                writeFileSync(join(folder, ".gitattributes"), "file.txt filter=lfs\nother.txt filter=long\n");
            }

            await readEverywhere();
            gitOutput(nested, ["diff"]);

            expect(existsSync(marker)).toBe(false);
        } finally {
            if (previous.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
            else process.env.GIT_CONFIG_GLOBAL = previous.global;
            if (previous.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
            else process.env.GIT_CONFIG_NOSYSTEM = previous.system;
        }
    });

    test("run no diff driver or textconv from a nested repository", async () => {
        const nested = join(workspace, "nested");
        repository(nested);
        git(nested, "config", "diff.x.command", program);
        git(nested, "config", "diff.x.trustExitCode", "true");
        git(nested, "config", "diff.x.textconv", program);
        writeFileSync(join(nested, ".gitattributes"), "file.txt diff=x\n");

        await collectReviewerPathFacts(
            workspace,
            { id: "read-file", name: "read", input: { path: "nested/file.txt" } },
            [{
                action: { tool: "read", verb: "read", path: join(nested, "file.txt"), scope: "workspace" },
                outcome: "review",
                rule: "profile.default",
            }],
        );
        gitOutput(nested, ["diff"]);

        expect(existsSync(marker)).toBe(false);
    });

    test("fetch no missing object from a partial clone's remote", () => {
        const nested = join(workspace, "nested");
        repository(nested);
        git(nested, "config", "core.repositoryformatversion", "1");
        git(nested, "config", "extensions.partialclone", "origin");
        git(nested, "config", "remote.origin.url", join(root, "remote"));
        git(nested, "config", "remote.origin.promisor", "true");
        git(nested, "config", "remote.origin.uploadpack", program);
        const blob = execFileSync("git", ["-C", nested, "rev-parse", "HEAD:file.txt"], { encoding: "utf8" }).trim();
        rmSync(join(nested, ".git", "objects", blob.slice(0, 2), blob.slice(2)));

        gitOutput(nested, ["diff", "HEAD"]);

        expect(existsSync(marker)).toBe(false);
    });

    test("read a search for the word diff as a search", () => {
        repository(workspace);

        writeFileSync(join(workspace, "file.txt"), "diff\n");

        expect(gitOutput(workspace, ["grep", "-n", "-e", "diff"])).toBe("file.txt:1:diff");
    });

    test("keep the configured programs while Airlock is off", async () => {
        writeFileSync(join(home, "config.json"), "{}");
        repository(workspace);
        git(workspace, "config", "filter.x.clean", program);
        writeFileSync(join(workspace, ".gitattributes"), "file.txt filter=x\n");

        gitRosterFacts(workspace);

        expect(existsSync(marker)).toBe(true);
    });
});

// Exactly what a person reads on every surface.
const NOT_PROTECTED = "Diff unavailable: Airlock's VM started without protecting this repo's .git. Run `vera host stop`, reopen Vera and run a command.";
const NO_RECORD = "Diff unavailable: Airlock has no record of protecting this repo. Run a command in Vera; if this stays, run `vera install airlock`, then `vera host stop`.";
const INSIDE = "Diff unavailable: this repo is inside a folder Airlock's VM can edit.";
const LINK = "Diff unavailable: this repo's .git is a link Airlock's VM can change.";
const CONFIG = "Diff unavailable: Airlock's VM can edit this repo's git config.";
const RECORDS = "Diff unavailable: Airlock's records in this Vera home cannot be read.";

interface StartedVm {
    // Folders whose `.git` the machine mounted read-only when it started.
    readonly protected?: readonly string[];
    readonly lends?: readonly { readonly host_path: string; readonly read_only: boolean }[];
}

// The records left in the home by a VM that has started for `folder`.
function vmStarted(folder: string, vm: StartedVm = {}): void {
    const state = join(home, "airlock");
    const name = airlockInstanceName(folder);
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, `${name}.config.json`), JSON.stringify({ name, workspace: folder }));
    writeFileSync(join(state, `${name}.lends.json`), JSON.stringify(vm.lends ?? []));
    const ids = (vm.protected ?? []).map((held) => {
        const found = statSync(join(held, ".git"), { bigint: true });
        return `${found.dev}:${found.ino}`;
    });
    writeFileSync(join(state, `${name}.protected.json`), JSON.stringify(ids));
}

// Nothing reads this folder's changes, and no surface calls it clean.
async function expectNoDiff(folder: string, why: string): Promise<void> {
    const facts = gitRosterFacts(folder);
    expect(facts.changes_unavailable).toBe(why);
    expect(facts).not.toHaveProperty("dirty");
    expect(facts).not.toHaveProperty("changed_files");
    expect(facts).not.toHaveProperty("changed_file_count");
    expect(gitOutput(folder, ["status", "--porcelain"])).toBeUndefined();
    expect(gitOutput(folder, ["diff", "HEAD"])).toBeUndefined();
    expect(gitOutput(folder, ["grep", "-n", "-e", "two"])).toBeUndefined();
    await expect(readWorkspaceDiff(folder, new AbortController().signal)).rejects.toThrow(why);
    expect(await runGitTask({ kind: "files", folder, scope: "uncommitted", destination: null }))
        .toEqual({ kind: "failure", ok: false, reason: why });
    expect(await runGitTask({ kind: "paths", folder }))
        .toEqual({ kind: "failure", ok: false, reason: why });
    expect(existsSync(marker)).toBe(false);
}

function expectDiff(folder: string): void {
    expect(gitOutput(folder, ["status", "--porcelain"])).toContain("file.txt");
}

async function reviewerState(path: string): Promise<string | undefined> {
    const facts = await collectReviewerPathFacts(
        workspace,
        { id: "read-file", name: "read", input: { path } },
        [{ action: { tool: "read", verb: "read", path, scope: "workspace" }, outcome: "review", rule: "profile.default" }],
    );
    return facts[0]?.trackedGitState;
}

describe("@core host diffs run only where the Airlock VM cannot write the git config", () => {
    test("runs in a workspace whose .git the VM holds read-only", async () => {
        repository(workspace);
        plant(workspace);
        vmStarted(workspace, { protected: [workspace] });

        await readEverywhere();

        expect(existsSync(marker)).toBe(false);
    });

    test("does not run in a repository nested in the workspace", async () => {
        repository(workspace);
        const nested = join(workspace, "nested");
        repository(nested);
        plant(nested);
        vmStarted(workspace, { protected: [workspace] });

        await expectNoDiff(nested, INSIDE);
        expect(await reviewerState(join(nested, "file.txt"))).toBe("unavailable");
    });

    test("does not run in a .git created after the VM started", async () => {
        vmStarted(workspace);
        repository(workspace);
        plant(workspace);

        await expectNoDiff(workspace, NOT_PROTECTED);
    });

    test("does not run in a .git that replaced the one the VM holds", async () => {
        repository(workspace);
        vmStarted(workspace, { protected: [workspace] });
        renameSync(join(workspace, ".git"), join(root, "old-git"));
        repository(workspace);

        await expectNoDiff(workspace, NOT_PROTECTED);
    });

    test("runs in a repository around a workspace subfolder, whatever appears inside it", async () => {
        const outer = join(root, "outer");
        repository(outer);
        const inner = join(outer, "inner");
        mkdirSync(inner);
        vmStarted(inner);
        expectDiff(inner);

        repository(join(root, "planted"));
        plant(join(root, "planted"));
        renameSync(join(root, "planted", ".git"), join(inner, ".git"));

        await expectNoDiff(inner, NOT_PROTECTED);
    });

    test("does not trust a .git file the VM could have written", async () => {
        repository(workspace);
        const outside = join(root, "outside");
        repository(outside);
        const nested = join(workspace, "nested");
        mkdirSync(nested);
        writeFileSync(join(nested, ".git"), `gitdir: ${join(outside, ".git")}\n`);
        writeFileSync(join(nested, "file.txt"), "two\n");
        vmStarted(workspace, { protected: [workspace] });

        await expectNoDiff(nested, INSIDE);
    });

    test("does not run where the config includes a file the VM can write", async () => {
        repository(workspace);
        git(workspace, "config", "include.path", "../extra");
        vmStarted(workspace, { protected: [workspace] });
        await expectNoDiff(workspace, CONFIG);

        git(workspace, "config", "include.path", join(root, "link"));
        symlinkSync(join(workspace, "extra"), join(root, "link"));
        await expectNoDiff(workspace, CONFIG);
    });

    test("does not run where commondir points into what the VM can write", async () => {
        const outside = join(root, "outside");
        repository(outside);
        repository(join(workspace, "shared"));
        writeFileSync(join(outside, ".git", "commondir"), `${join(workspace, "shared", ".git")}\n`);
        vmStarted(workspace);

        expect(gitOutput(outside, ["status", "--porcelain"])).toBeUndefined();
    });

    test("does not run in a folder lent for writing, and does in one lent to read", async () => {
        const lent = join(root, "lent");
        repository(join(lent, "deep"));
        vmStarted(workspace, { lends: [{ host_path: lent, read_only: false }] });
        await expectNoDiff(join(lent, "deep"), INSIDE);

        vmStarted(workspace, { lends: [{ host_path: lent, read_only: true }] });
        expectDiff(join(lent, "deep"));
    });

    test("does not run when the record of what the VM mounts cannot be read", async () => {
        repository(workspace);
        vmStarted(workspace, { protected: [workspace] });
        writeFileSync(join(home, "airlock", `${airlockInstanceName(workspace)}.lends.json`), "{");

        await expectNoDiff(workspace, RECORDS);
    });
});

describe("@core a linked worktree the VM can write", () => {
    let main: string;
    let gitDir: string;

    // The workspace is a worktree of a repository the VM cannot write.
    beforeEach(() => {
        main = join(root, "main");
        repository(main);
        rmSync(workspace, { recursive: true, force: true });
        git(main, "worktree", "add", "-q", "-b", "side", workspace);
        writeFileSync(join(workspace, "file.txt"), "two\n");
        gitDir = join(main, ".git", "worktrees", basename(workspace));
        vmStarted(workspace);
    });

    function pointTo(folder: string, target: string): void {
        writeFileSync(join(folder, ".git"), `gitdir: ${target}\n`);
    }

    test("shows its changes", () => {
        expectDiff(workspace);
        expect(gitRosterFacts(workspace).changed_files).toEqual(["file.txt"]);
    });

    test("stays pinned to the checked git dir when its .git file changes", () => {
        const command = hostGit(workspace, ["status", "--porcelain"]);

        expect(command.env.GIT_DIR).toBe(realpathSync(gitDir));
        expect(command.env.GIT_COMMON_DIR).toBe(realpathSync(join(main, ".git")));
        expect(command.env.GIT_WORK_TREE).toBe(realpathSync(workspace));
    });

    test("does not run when its .git file points at the main git folder", async () => {
        pointTo(workspace, join(main, ".git"));

        await expectNoDiff(workspace, NOT_PROTECTED);
    });

    test("does not run when its .git file points at another worktree", async () => {
        git(main, "worktree", "add", "-q", "-b", "other", join(root, "other"));
        pointTo(workspace, join(main, ".git", "worktrees", "other"));

        await expectNoDiff(workspace, NOT_PROTECTED);
    });

    test("does not run in a folder that borrows a worktree's git dir", async () => {
        const copy = join(workspace, "copy");
        mkdirSync(copy);
        pointTo(copy, gitDir);
        writeFileSync(join(copy, "file.txt"), "two\n");

        await expectNoDiff(copy, INSIDE);
    });

    test("does not run with a git dir the VM made", async () => {
        const forged = join(workspace, "forged");
        mkdirSync(forged);
        writeFileSync(join(forged, "HEAD"), "ref: refs/heads/side\n");
        writeFileSync(join(forged, "commondir"), `${join(main, ".git")}\n`);
        writeFileSync(join(forged, "gitdir"), `${join(workspace, ".git")}\n`);
        pointTo(workspace, forged);

        await expectNoDiff(workspace, CONFIG);
    });

    test("does not run when the common git folder is one the VM can write", async () => {
        const inside = join(workspace, "inside");
        repository(inside);
        git(inside, "worktree", "add", "-q", "-b", "side", join(workspace, "tree"));

        await expectNoDiff(join(workspace, "tree"), CONFIG);
    });

    test("does not run when its own config includes a file the VM can write", async () => {
        git(main, "config", "extensions.worktreeConfig", "true");
        git(workspace, "config", "--worktree", "include.path", join(workspace, "extra"));

        await expectNoDiff(workspace, CONFIG);
    });

    test("does not run when config.worktree links into what the VM can write", async () => {
        symlinkSync(join(workspace, "extra"), join(gitDir, "config.worktree"));

        await expectNoDiff(workspace, CONFIG);
    });
});

describe("@core a refused diff says why", () => {
    test("says there is no record when the VM never recorded one", async () => {
        repository(workspace);
        vmStarted(workspace);
        rmSync(join(home, "airlock", `${airlockInstanceName(workspace)}.protected.json`));

        await expectNoDiff(workspace, NO_RECORD);
    });

    test("does not offer a restart for a repository another workspace contains", async () => {
        repository(workspace);
        vmStarted(workspace, { protected: [workspace] });
        vmStarted(root);

        await expectNoDiff(workspace, INSIDE);
    });

    test("names a .git link the VM can change", async () => {
        repository(join(root, "outside"));
        symlinkSync(join(root, "outside", ".git"), join(workspace, ".git"));
        vmStarted(workspace);

        await expectNoDiff(workspace, LINK);
    });
});
