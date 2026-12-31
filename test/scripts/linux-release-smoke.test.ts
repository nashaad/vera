import { afterEach, expect, test } from "bun:test";
import {
    chmodSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const directories: string[] = [];

afterEach(() => {
    for (const directory of directories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function run(
    command: string,
    args: readonly string[],
    cwd: string,
    options: { input?: string; env?: NodeJS.ProcessEnv } = {},
): string {
    const result = spawnSync(command, args, {
        cwd,
        encoding: "utf8",
        input: options.input,
        env: options.env ?? process.env,
    });
    if (result.status !== 0) {
        throw new Error(`${command} failed: ${result.error ?? result.stderr}`);
    }
    return result.stdout;
}

function captureSmoke(repo: string, directory: string): string {
    const bin = join(directory, "bin");
    const capture = join(directory, "capture");
    mkdirSync(bin);
    mkdirSync(capture);
    const docker = join(bin, "docker");
    writeFileSync(docker, `#!/bin/sh
set -eu
if [ "$1" = info ]; then exit 0; fi
shift
while [ "$#" -gt 0 ]; do
    if [ "$1" = -v ]; then
        case "$2" in
            *:/smoke)
                work=\${2%:/smoke}
                cp "$work/source.bundle" "$SMOKE_CAPTURE/source.bundle"
                cp "$work/changes.tar" "$SMOKE_CAPTURE/changes.tar"
                cp "$work/deleted.list" "$SMOKE_CAPTURE/deleted.list"
                : > "$work/out/vera-linux-x64.tar.gz"
                ;;
        esac
        shift
    fi
    shift
done
`);
    chmodSync(docker, 0o755);
    run("sh", ["scripts/linux-release-smoke.sh", "x64"], repo, {
        env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            SMOKE_CAPTURE: capture,
            TMPDIR: directory,
            VERA_SMOKE_KEEP: "",
        },
    });
    return capture;
}

test("the release overlay contains the live worktree, including staged changes", () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-smoke-overlay-"));
    directories.push(directory);
    const repo = join(directory, "repo");
    mkdirSync(join(repo, "scripts"), { recursive: true });
    copyFileSync(
        join(import.meta.dir, "../../scripts/linux-release-smoke.sh"),
        join(repo, "scripts/linux-release-smoke.sh"),
    );
    for (const path of ["staged-edit", "staged-delete", "unstaged-delete", "restored", "old-name", "line\nbreak"]) {
        writeFileSync(join(repo, path), "base\n");
    }
    writeFileSync(join(repo, ".gitignore"), "ignored\n");
    run("git", ["init", "-q"], repo);
    run("git", ["add", "--all"], repo);
    const tree = run("git", ["write-tree"], repo).trim();
    const commit = run("git", [
        "-c", "user.name=nashaad", "-c", "user.email=nashaad@gmail.com", "commit-tree", tree,
    ], repo, { input: "scratch baseline\n" }).trim();
    run("git", ["update-ref", "refs/heads/main", commit], repo);
    run("git", ["symbolic-ref", "HEAD", "refs/heads/main"], repo);

    writeFileSync(join(repo, "staged-edit"), "staged\n");
    writeFileSync(join(repo, "staged-new"), "new\n");
    run("git", ["add", "staged-edit", "staged-new"], repo);
    writeFileSync(join(repo, "staged-edit"), "latest\n");
    run("git", ["rm", "-q", "--", "staged-delete", "restored"], repo);
    writeFileSync(join(repo, "restored"), "restored\n");
    unlinkSync(join(repo, "unstaged-delete"));
    unlinkSync(join(repo, "line\nbreak"));
    run("git", ["mv", "old-name", "new-name"], repo);
    writeFileSync(join(repo, "untracked"), "untracked\n");
    writeFileSync(join(repo, "new\nline"), "newline\n");
    writeFileSync(join(repo, "ignored"), "ignored\n");

    const capture = captureSmoke(repo, directory);
    const clone = join(directory, "clone");
    run("git", ["clone", "-q", join(capture, "source.bundle"), clone], directory);
    const deletions = readFileSync(join(capture, "deleted.list"), "utf8").split("\0").filter(Boolean);
    for (const path of deletions) unlinkSync(join(clone, path));
    run("tar", ["-xf", join(capture, "changes.tar"), "-C", clone], directory);

    for (const [path, content] of [
        ["staged-edit", "latest\n"],
        ["staged-new", "new\n"],
        ["restored", "restored\n"],
        ["new-name", "base\n"],
        ["untracked", "untracked\n"],
        ["new\nline", "newline\n"],
    ] as const) {
        expect(readFileSync(join(clone, path), "utf8")).toBe(content);
    }
    for (const path of ["staged-delete", "unstaged-delete", "old-name", "line\nbreak", "ignored"]) {
        expect(existsSync(join(clone, path))).toBe(false);
    }
    expect(run("git", ["rev-parse", "--is-shallow-repository"], clone).trim()).toBe("false");
});

test("the release overlay preserves shallow checkout history boundaries", () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-smoke-shallow-"));
    directories.push(directory);
    const source = join(directory, "source");
    mkdirSync(join(source, "scripts"), { recursive: true });
    copyFileSync(
        join(import.meta.dir, "../../scripts/linux-release-smoke.sh"),
        join(source, "scripts/linux-release-smoke.sh"),
    );
    writeFileSync(join(source, "tracked"), "original\n");
    run("git", ["init", "-q"], source);
    run("git", ["add", "--all"], source);
    const tree = run("git", ["write-tree"], source).trim();
    const identity = ["-c", "user.name=nashaad", "-c", "user.email=nashaad@gmail.com"];
    const first = run("git", [...identity, "commit-tree", tree], source, { input: "first\n" }).trim();
    const head = run("git", [...identity, "commit-tree", tree, "-p", first], source, { input: "second\n" }).trim();
    run("git", ["update-ref", "refs/heads/main", head], source);
    run("git", ["symbolic-ref", "HEAD", "refs/heads/main"], source);

    const repo = join(directory, "shallow");
    run("git", ["clone", "-q", "--depth=1", pathToFileURL(source).href, repo], directory);
    run("git", ["checkout", "--detach", "-q", head], repo);
    expect(run("git", ["rev-parse", "--is-shallow-repository"], repo).trim()).toBe("true");
    writeFileSync(join(repo, "tracked"), "changed\n");
    writeFileSync(join(repo, "untracked"), "new\n");

    const capture = captureSmoke(repo, directory);
    const clone = join(directory, "clone");
    run("git", ["clone", "-q", join(capture, "source.bundle"), clone], directory);
    run("tar", ["-xf", join(capture, "changes.tar"), "-C", clone], directory);

    expect(run("git", ["rev-parse", "--is-shallow-repository"], clone).trim()).toBe("true");
    expect(run("git", ["log", "-1", "--format=%H"], clone).trim()).toBe(head);
    expect(readFileSync(join(clone, "tracked"), "utf8")).toBe("changed\n");
    expect(readFileSync(join(clone, "untracked"), "utf8")).toBe("new\n");
});
