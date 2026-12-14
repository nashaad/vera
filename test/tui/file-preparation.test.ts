import { expect, test } from "bun:test";
import { tuiFileLocation } from "../../clients/tui/file-preparation.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";

test("session folder lookup reports the host failure", async () => {
    const rt = { dependencies: { listSessionPage: async () => { throw new Error("host unavailable"); } } } as unknown as TuiRuntime;
    await expect(tuiFileLocation(rt, "crow", 30)).rejects.toThrow("host unavailable");
});

test("session folder lookup has a deadline across pages", async () => {
    let finish: ((result: { agents: never[]; nextCursor: string }) => void) | undefined;
    let calls = 0;
    const rt = { dependencies: { listSessionPage: () => {
        calls += 1;
        return new Promise((resolve) => { finish = resolve; });
    } } } as unknown as TuiRuntime;
    await expect(tuiFileLocation(rt, "crow", 20)).rejects.toThrow("Session folder lookup timed out");
    finish!({ agents: [], nextCursor: "next" });
    await Bun.sleep(5);
    expect(calls).toBe(1);
});
