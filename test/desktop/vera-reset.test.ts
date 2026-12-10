import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { detachedResetRun, resetPrefix, resetResultFile, takeResetResult } from "../../clients/desktop/src/reset.ts";

function withDir(run: (dir: string) => Promise<void> | void): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), "vera-desktop-reset-"));
    return Promise.resolve(run(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

// A stand-in launcher: records whether the app was still running when it ran, then prints what a real reset prints.
function fakeLauncher(dir: string, appPid: number, output = "Kept the current build, which starts. Run 'vera' to start."): string {
    const path = join(dir, "vera");
    writeFileSync(path, [
        "#!/bin/sh",
        `if kill -0 ${appPid} 2>/dev/null; then echo app-running; else echo app-gone; fi > '${join(dir, "launcher-ran")}'`,
        `echo "$*" > '${join(dir, "launcher-args")}'`,
        `echo "${output}"`,
        "",
    ].join("\n"), { mode: 0o755 });
    return path;
}

test("the reset uses the install prefix the person chose", () => {
    expect(resetPrefix({ VERA_INSTALL_PREFIX: "/opt/vera" })).toBe("/opt/vera");
    expect(resetPrefix({})).toEndWith(".local");
});

test("the helper waits for the app to quit, then resets, records the result and opens the app again", () => withDir(async (dir) => {
    const app = Bun.spawn(["sleep", "1"]);
    const result = resetResultFile(dir);
    const run = detachedResetRun({
        waitPid: app.pid,
        launcher: fakeLauncher(dir, app.pid),
        resultFile: result,
        relaunch: ["sh", "-c", `touch '${join(dir, "relaunched")}'`],
    });
    const helper = Bun.spawn([run.command, ...run.args]);
    expect(await helper.exited).toBe(0);

    expect(readFileSync(join(dir, "launcher-ran"), "utf8").trim()).toBe("app-gone");
    expect(readFileSync(join(dir, "launcher-args"), "utf8").trim()).toBe("reset --yes");
    expect(readFileSync(result, "utf8")).toBe("exit 0\nKept the current build, which starts. Run 'vera' to start.\n");
    expect(existsSync(join(dir, "relaunched"))).toBe(true);
}));

test("the helper changes nothing when the app does not quit in time", () => withDir(async (dir) => {
    const result = resetResultFile(dir);
    const run = detachedResetRun({
        waitPid: process.pid,
        launcher: fakeLauncher(dir, process.pid),
        resultFile: result,
        waitSeconds: 1,
        relaunch: ["sh", "-c", `touch '${join(dir, "relaunched")}'`],
    });
    const helper = Bun.spawn([run.command, ...run.args]);
    expect(await helper.exited).toBe(1);
    expect(existsSync(join(dir, "launcher-ran"))).toBe(false);
    expect(existsSync(join(dir, "relaunched"))).toBe(false);
    expect(takeResetResult(result)).toEqual({ ok: false, message: "Vera did not quit, so the reset did not run. Nothing was changed." });
}));

test("the reopened app shows a successful reset once", () => withDir((dir) => {
    const result = resetResultFile(dir);
    writeFileSync(result, "exit 0\nVera now runs the known-good build. Run 'vera' to start.\nYour data was moved to /home/x/.vera.reset-1. Nothing was deleted.\n");
    expect(takeResetResult(result)).toEqual({
        ok: true,
        message: "Vera now runs the known-good build. Run 'vera' to start.\nYour data was moved to /home/x/.vera.reset-1. Nothing was deleted.",
    });
    expect(takeResetResult(result)).toBeUndefined();
}));

test("the reopened app shows why a reset failed", () => withDir((dir) => {
    const result = resetResultFile(dir);
    writeFileSync(result, "exit 1\nvera reset: no build can start, so there is nothing to reset to. Nothing was changed. Reinstall Vera with install.sh.\n");
    const outcome = takeResetResult(result);
    expect(outcome?.ok).toBe(false);
    expect(outcome?.message).toContain("Nothing was changed");
}));

test("a reset that ended with no message still says how it ended", () => withDir((dir) => {
    const result = resetResultFile(dir);
    writeFileSync(result, "exit 2\n");
    expect(takeResetResult(result)).toEqual({ ok: false, message: "The reset did not finish (exit 2). Nothing else was changed." });
}));

test("an old result the app never showed is dropped unread", () => withDir((dir) => {
    const result = resetResultFile(dir);
    writeFileSync(result, "exit 0\nKept.\n");
    const hourAgo = (Date.now() - 60 * 60_000) / 1000;
    utimesSync(result, hourAgo, hourAgo);
    expect(statSync(result).isFile()).toBe(true);
    expect(takeResetResult(result)).toBeUndefined();
    expect(existsSync(result)).toBe(false);
}));
