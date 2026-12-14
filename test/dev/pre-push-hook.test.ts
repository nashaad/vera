import { describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../dev/hooks/pre-push", import.meta.url));
const SHA = "a".repeat(40);
const ZERO = "0".repeat(40);
const BRANCH = `refs/heads/main ${SHA} refs/heads/main ${ZERO}\n`;
const DELETION = `(delete) ${ZERO} refs/heads/old ${SHA}\n`;
const REMINDER = "pre-push: the full suite is bun test; this hook does not run it.\n";
const BOT_EMAIL = "nashaad-bot@users.noreply.github.com";
const NASH_EMAIL = "nashaad@example.com";

function runHook(input: string): ReturnType<typeof spawnSync> {
    return spawnSync(HOOK, [], {
        encoding: "utf8",
        env: { ...process.env, PATH: "" },
        input,
    });
}

function gitEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
    return {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: NASH_EMAIL,
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: NASH_EMAIL,
        ...extra,
    };
}

function git(cwd: string, args: string[], extraEnv: Record<string, string | undefined> = {}): string {
    const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
        cwd,
        encoding: "utf8",
        env: gitEnv(extraEnv),
    });
    if (result.status !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${String(result.stderr)}`);
    }
    return String(result.stdout).trim();
}

function makeRepo(): string {
    const repo = mkdtempSync(join(tmpdir(), "vera-pre-push-"));
    git(repo, ["init", "-q", "-b", "main"]);
    return repo;
}

function withRepo(callback: (repo: string) => void): void {
    const repo = makeRepo();
    try {
        callback(repo);
    } finally {
        rmSync(repo, { recursive: true, force: true });
    }
}

function commit(repo: string, subject: string, email: string, committerEmail = NASH_EMAIL): string {
    git(repo, ["commit", "-q", "--allow-empty", "-m", subject], {
        GIT_AUTHOR_NAME: email === BOT_EMAIL ? "nashaad-bot" : "nashaad",
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: committerEmail === BOT_EMAIL ? "nashaad-bot" : "nashaad",
        GIT_COMMITTER_EMAIL: committerEmail,
    });
    return git(repo, ["rev-parse", "HEAD"]);
}

function mainPush(localSha: string, remoteSha: string): string {
    return `refs/heads/main ${localSha} refs/heads/main ${remoteSha}\n`;
}

function runHookIn(cwd: string, input: string): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(HOOK, [], {
        cwd,
        encoding: "utf8",
        env: gitEnv(),
        input,
    });
    return {
        status: result.status,
        stdout: String(result.stdout ?? ""),
        stderr: String(result.stderr ?? ""),
    };
}

describe("pre-push hook", () => {
    test("@core a branch push prints a reminder and succeeds without bun", () => {
        const result = runHook(BRANCH);

        expect(result.status).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe(REMINDER);
    });

    test("@core deletion-only refs are silent", () => {
        const zero256 = "0".repeat(64);
        const deletion256 = `(delete) ${zero256} refs/heads/other ${"b".repeat(64)}\n`;
        const result = runHook(DELETION + deletion256);

        expect(result.status).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
    });

    test("@core empty refs are silent", () => {
        const result = runHook("");

        expect(result.status).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
    });

    test("@core mixed refs print one reminder", () => {
        const result = runHook(DELETION + BRANCH + DELETION);

        expect(result.status).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe(REMINDER);
    });

    test("@core the last ref does not need a trailing newline", () => {
        const result = runHook(BRANCH.trimEnd());

        expect(result.status).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe(REMINDER);
    });

    test("@core a closed reminder pipe does not fail the push", async () => {
        const child = spawn(HOOK, [], {
            env: { ...process.env, PATH: "" },
            stdio: ["pipe", "pipe", "pipe"],
        });
        const stdout: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
        child.stderr.destroy();
        child.stdin.end(BRANCH);
        const status = await new Promise<number | null>((resolve, reject) => {
            child.once("error", reject);
            child.once("close", (code) => resolve(code));
        });

        expect(status).toBe(0);
        expect(Buffer.concat(stdout).toString("utf8")).toBe("");
    });

    test("@core closed stderr with errexit does not fail the push", () => {
        const result = spawnSync("/bin/sh", [
            "-c",
            'exec 2>&-; exec "$1"',
            "sh",
            HOOK,
        ], {
            encoding: "utf8",
            env: { ...process.env, PATH: "", SHELLOPTS: "errexit" },
            input: BRANCH,
        });

        expect(result.status).toBe(0);
        expect(result.stdout).toBe("");
    });
});

describe("pre-push hook bot author notice", () => {
    test("@core a bot commit on a new main prints a notice", () => {
        withRepo(repo => {
            const sha = commit(repo, "bot change", BOT_EMAIL);
            const short = git(repo, ["rev-parse", "--short", "HEAD"]);
            const result = runHookIn(repo, mainPush(sha, ZERO));

            expect(result.status).toBe(0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toContain("pre-push: 1 commit going to main is authored by nashaad-bot:");
            expect(result.stderr).toContain(`  ${short} bot change`);
            expect(result.stderr).toContain("pre-push: this is only a notice; the push continues.");
            expect(result.stderr.endsWith(REMINDER)).toBe(true);
        });
    });

    test("@core nashaad-only commits to main print no notice", () => {
        withRepo(repo => {
            commit(repo, "first change", NASH_EMAIL);
            const sha = commit(repo, "second change", NASH_EMAIL);
            const result = runHookIn(repo, mainPush(sha, ZERO));

            expect(result.status).toBe(0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toBe(REMINDER);
        });
    });

    test("@core a bot commit pushed to another branch prints no notice", () => {
        withRepo(repo => {
            commit(repo, "base change", NASH_EMAIL);
            git(repo, ["checkout", "-q", "-b", "feature"]);
            const sha = commit(repo, "bot feature", BOT_EMAIL);
            const result = runHookIn(repo, `refs/heads/feature ${sha} refs/heads/feature ${ZERO}\n`);

            expect(result.status).toBe(0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toBe(REMINDER);
        });
    });

    test("@core deleting main prints no notice", () => {
        withRepo(repo => {
            const sha = commit(repo, "base change", NASH_EMAIL);
            const result = runHookIn(repo, `(delete) ${ZERO} refs/heads/main ${sha}\n`);

            expect(result.status).toBe(0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toBe("");
        });
    });

    test("@core an unknown remote sha falls back to local commits", () => {
        withRepo(repo => {
            const sha = commit(repo, "bot change", BOT_EMAIL);
            const result = runHookIn(repo, mainPush(sha, "f".repeat(40)));

            expect(result.status).toBe(0);
            expect(result.stderr).toContain("1 commit going to main is authored by nashaad-bot");
            expect(result.stderr).toContain("bot change");
            expect(result.stderr).not.toContain("fatal");
        });
    });

    test("@core a known remote sha reports only new bot commits", () => {
        withRepo(repo => {
            const base = commit(repo, "base change", NASH_EMAIL);
            const sha = commit(repo, "bot change", BOT_EMAIL);
            const result = runHookIn(repo, mainPush(sha, base));

            expect(result.status).toBe(0);
            expect(result.stderr).toContain("1 commit going to main is authored by nashaad-bot");
            expect(result.stderr).toContain("bot change");
            expect(result.stderr).not.toContain("base change");
        });
    });

    test("@core a bot commit already on the remote is not listed", () => {
        withRepo(repo => {
            const botSha = commit(repo, "bot base", BOT_EMAIL);
            const sha = commit(repo, "nashaad on top", NASH_EMAIL);
            const result = runHookIn(repo, mainPush(sha, botSha));

            expect(result.status).toBe(0);
            expect(result.stderr).toBe(REMINDER);
        });
    });

    test("@core a bot commit on a remote-tracking ref is not listed", () => {
        withRepo(repo => {
            const known = commit(repo, "bot already pushed", BOT_EMAIL);
            git(repo, ["update-ref", "refs/remotes/origin/main", known]);
            const sha = commit(repo, "bot new", BOT_EMAIL);
            const result = runHookIn(repo, mainPush(sha, ZERO));

            expect(result.status).toBe(0);
            expect(result.stderr).toContain("1 commit going to main is authored by nashaad-bot");
            expect(result.stderr).toContain("bot new");
            expect(result.stderr).not.toContain("bot already pushed");
        });
    });

    test("@core more than ten bot commits list ten and count the rest", () => {
        withRepo(repo => {
            let sha = "";
            for (let index = 1; index <= 12; index += 1) {
                sha = commit(repo, `bot change ${index}`, BOT_EMAIL);
            }
            const result = runHookIn(repo, mainPush(sha, ZERO));

            expect(result.status).toBe(0);
            expect(result.stderr).toContain(
                "pre-push: 12 commits going to main are authored by nashaad-bot:",
            );
            expect(result.stderr).toContain("pre-push: 2 more not shown.");
            const listed = result.stderr.split("\n").filter(line => line.startsWith("  "));
            expect(listed).toHaveLength(10);
        });
    });

    test("@core a bot committer with a nashaad author prints no notice", () => {
        withRepo(repo => {
            const sha = commit(repo, "human change", NASH_EMAIL, BOT_EMAIL);
            const result = runHookIn(repo, mainPush(sha, ZERO));

            expect(result.status).toBe(0);
            expect(result.stderr).toBe(REMINDER);
        });
    });

    test("@core a git failure inside the check stays quiet", () => {
        const dir = mkdtempSync(join(tmpdir(), "vera-pre-push-bare-"));
        try {
            const result = runHookIn(dir, mainPush(SHA, ZERO));

            expect(result.status).toBe(0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toBe(REMINDER);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test("@core a closed stderr does not disturb a bot notice", () => {
        withRepo(repo => {
            const sha = commit(repo, "bot change", BOT_EMAIL);
            const result = spawnSync("/bin/sh", ["-c", 'exec 2>&-; exec "$1"', "sh", HOOK], {
                cwd: repo,
                encoding: "utf8",
                env: gitEnv(),
                input: mainPush(sha, ZERO),
            });

            expect(result.status).toBe(0);
            expect(result.stdout).toBe("");
        });
    });
});
