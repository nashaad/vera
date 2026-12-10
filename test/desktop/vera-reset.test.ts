import { expect, test } from "bun:test";

import { resetRun, runVeraReset, type ResetExec } from "../../clients/desktop/src/reset.ts";

test("the desktop runs the installed launcher's reset with --yes", () => {
    const run = resetRun("/home/someone/.local");
    expect(run.command).toBe("/home/someone/.local/bin/vera");
    expect(run.args).toEqual(["reset", "--yes"]);
});

test("a successful reset reports the launcher's last line", async () => {
    const exec: ResetExec = async () => ({ code: 0, stdout: "Moved data.\nVera now runs the known-good build. Run 'vera' to start.\n", stderr: "" });
    const outcome = await runVeraReset(exec);
    expect(outcome).toEqual({ ok: true, message: "Vera now runs the known-good build. Run 'vera' to start." });
});

test("a failed reset reports the reason and changes nothing for the person to undo", async () => {
    const exec: ResetExec = async () => ({ code: 1, stdout: "", stderr: "vera reset: no build can start, so there is nothing to reset to. Nothing was changed.\n" });
    const outcome = await runVeraReset(exec);
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("Nothing was changed");
});

test("a reset that exits with no message still says how it ended", async () => {
    const exec: ResetExec = async () => ({ code: 2, stdout: "", stderr: "" });
    const outcome = await runVeraReset(exec);
    expect(outcome).toEqual({ ok: false, message: "The reset did not finish (exit 2). Nothing else was changed." });
});
