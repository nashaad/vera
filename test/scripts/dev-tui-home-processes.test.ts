import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processesUsingHome } from "../../scripts/dev-tui.ts";

test("processes using a home are identified by their launch environment", async () => {
    const home = mkdtempSync(join(tmpdir(), "dev-tui-home-processes-"));
    const script = "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));";
    const foreign = Bun.spawn([process.execPath, "-e", script, `VERA_HOME=${home}`], {
        env: { PATH: process.env.PATH }, stdin: "pipe", stdout: "ignore", stderr: "ignore",
    });
    const matching = Bun.spawn([process.execPath, "-e", script], {
        env: { PATH: process.env.PATH, VERA_HOME: home }, stdin: "pipe", stdout: "ignore", stderr: "ignore",
    });
    try {
        await Bun.sleep(100);
        const pids = processesUsingHome(home).map((record) => record.pid);
        expect(pids).toContain(matching.pid);
        expect(pids).not.toContain(foreign.pid);
    } finally {
        foreign.stdin.end();
        matching.stdin.end();
        await Promise.all([foreign.exited, matching.exited]);
        rmSync(home, { recursive: true, force: true });
    }
});
