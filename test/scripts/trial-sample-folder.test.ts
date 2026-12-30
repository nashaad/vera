import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { candidateHomePath, runDevTui } from "../../scripts/dev-tui.ts";
import {
    FACTORY_HELLO_SESSION_ID,
    FACTORY_TOOLS_SESSION_ID,
    synthesizeFactoryHome,
} from "../../scripts/synthesize-factory-home.ts";
import { useTrialSampleFolder } from "../../scripts/trial-sample-folder.ts";

const DEV_DESKTOP = fileURLToPath(new URL("../../scripts/dev-desktop.ts", import.meta.url));
const SESSION_IDS = [FACTORY_HELLO_SESSION_ID, FACTORY_TOOLS_SESSION_ID];

function git(cwd: string, ...args: string[]): void {
    Bun.spawnSync(["git", ...args], { cwd });
}

function linkedWorktree(root: string): string {
    const repository = join(root, "repository");
    const checkout = join(root, "sample-trial");
    mkdirSync(repository);
    git(repository, "init", "-q");
    git(repository, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture", "--allow-empty");
    git(repository, "worktree", "add", "-q", checkout);
    synthesizeFactoryHome(join(checkout, "dev", "factory-home"));
    return realpathSync(checkout);
}

function sessionPath(home: string, sessionId: string): string {
    return join(home, "runtime", "sessions", `${sessionId}.jsonl`);
}

function sessionCwd(home: string, sessionId: string): string {
    const header = readFileSync(sessionPath(home, sessionId), "utf8").split("\n")[0]!;
    return (JSON.parse(header) as { cwd: string }).cwd;
}

function setSessionCwd(home: string, sessionId: string, cwd: string): void {
    const [header, ...rest] = readFileSync(sessionPath(home, sessionId), "utf8").split("\n");
    const record = { ...JSON.parse(header!), cwd };
    writeFileSync(sessionPath(home, sessionId), [JSON.stringify(record), ...rest].join("\n"));
}

function expectSampleFolder(home: string): void {
    const sample = join(dirname(home), "sample");
    expect(existsSync(sample)).toBe(true);
    for (const id of SESSION_IDS) expect(sessionCwd(home, id)).toBe(sample);
}

test("a dev:tui trial gives the seeded sessions a folder that exists", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-trial-sample-"));
    try {
        const worktree = linkedWorktree(root);
        const temporaryRoot = join(root, "instances");
        const home = candidateHomePath(worktree, temporaryRoot);
        const launch = () => runDevTui([], worktree, { temporaryRoot, spawnTui: async () => 0 });

        expect(await launch()).toBe(0);
        expectSampleFolder(home);
        const factory = join(worktree, "dev", "factory-home");
        expect(sessionCwd(factory, FACTORY_HELLO_SESSION_ID)).toBe("/tmp/vera-factory");

        // A home cloned earlier still names the old folder; a moved session stays where it was put.
        rmSync(join(dirname(home), "sample"), { recursive: true, force: true });
        setSessionCwd(home, FACTORY_HELLO_SESSION_ID, "/tmp/vera-factory");
        setSessionCwd(home, FACTORY_TOOLS_SESSION_ID, root);
        expect(await launch()).toBe(0);
        expect(existsSync(join(dirname(home), "sample"))).toBe(true);
        expect(sessionCwd(home, FACTORY_HELLO_SESSION_ID)).toBe(join(dirname(home), "sample"));
        expect(sessionCwd(home, FACTORY_TOOLS_SESSION_ID)).toBe(root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a dev:desktop trial gives the seeded sessions a folder that exists", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-trial-sample-"));
    try {
        const worktree = linkedWorktree(root);
        const launched = Bun.spawnSync([process.execPath, DEV_DESKTOP, "--home-only"], {
            cwd: worktree,
            env: { ...process.env, TMPDIR: root },
        });
        expect(launched.exitCode).toBe(0);
        const home = /^Home: (.+)$/m.exec(launched.stdout.toString())![1]!;
        expect(home.startsWith(root)).toBe(true);
        expectSampleFolder(home);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("dev:desktop leaves sessions alone until the old host is stopped", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-trial-sample-"));
    try {
        const worktree = linkedWorktree(root);
        const launch = (flag: string) => Bun.spawnSync([process.execPath, DEV_DESKTOP, flag], {
            cwd: worktree,
            env: { ...process.env, TMPDIR: root },
        });
        const home = /^Home: (.+)$/m.exec(launch("--home-only").stdout.toString())![1]!;
        setSessionCwd(home, FACTORY_HELLO_SESSION_ID, "/tmp/vera-factory");
        // A lockfile with no readable PID cannot be stopped, so the launch ends at the stop.
        writeFileSync(join(home, "runtime", "host.json"), "{");

        expect(launch("--no-build").exitCode).not.toBe(0);
        expect(sessionCwd(home, FACTORY_HELLO_SESSION_ID)).toBe("/tmp/vera-factory");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test.each([
    ["empty", ""],
    ["garbage", "not json\n"],
    ["truncated", "{\"type\":\"session\",\"cwd\":\"/tmp/vera-fac"],
    ["null", "null\n"],
    ["incomplete", "{\"cwd\":\"/tmp/vera-factory\"}\n"],
])("a sample session is skipped with a warning when its header is %s", async (_name, content) => {
    const root = mkdtempSync(join(tmpdir(), "vera-trial-sample-"));
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
        const home = join(root, ".vera");
        synthesizeFactoryHome(home);
        writeFileSync(sessionPath(home, FACTORY_HELLO_SESSION_ID), content);

        await useTrialSampleFolder(home);

        expect(readFileSync(sessionPath(home, FACTORY_HELLO_SESSION_ID), "utf8")).toBe(content);
        expect(sessionCwd(home, FACTORY_TOOLS_SESSION_ID)).toBe(join(root, "sample"));
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0]![0])).not.toContain("\n");
    } finally {
        warn.mockRestore();
        rmSync(root, { recursive: true, force: true });
    }
});
