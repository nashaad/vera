import { expect, test } from "bun:test";
import { runCli } from "../clients/cli/main.ts";

test("@core plain stop reports unverified workers without claiming turns ended", async () => {
    let output = "";
    const code = await runCli(["host", "stop", "--yes"], {
        platform: "win32",
        dispatchToHostRelease: async () => undefined,
        stdout: { write: (text: string) => { output += text; } },
        stopHost: async (options) => {
            expect(options.reportUnverifiedWindowsWorkers).toBe(true);
            return { pid: 101, endedBy: "stopped", unverifiedWorkerPids: [202, 203] };
        },
    });
    expect(code).toBe(1);
    expect(output).toContain("PID 202: left running, not verified");
    expect(output).toContain("PID 203: left running, not verified");
    expect(output).not.toContain("turns ended");
});

test("@core force stop reports unverified workers after host-only fallback", async () => {
    let output = "";
    const code = await runCli(["host", "stop", "--yes", "--force"], {
        platform: "win32",
        dispatchToHostRelease: async () => undefined,
        stdout: { write: (text: string) => { output += text; } },
        stopHost: async () => ({ pid: 101, endedBy: "no_answer" }),
        forceStopHost: async (options) => {
            expect(options?.reportUnverifiedWindowsWorkers).toBe(true);
            return { pid: 101, endedBy: "sigkill", unverifiedWorkerPids: [202] };
        },
    });
    expect(code).toBe(1);
    expect(output).toContain("PID 202: left running, not verified");
    expect(output).not.toContain("turns ended");
});
