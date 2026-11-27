import { expect, test } from "bun:test";
import { evictHome } from "../scripts/dev-tui.ts";

test("Windows eviction refuses an unverifiable home without listing or signalling", async () => {
    const messages: string[] = [];
    let touched = false;
    const result = await evictHome("candidate", { write: (text) => messages.push(text) }, {
        platform: "win32",
        processesUsingHome: () => { touched = true; return []; },
        signalProcess: () => { touched = true; },
    });
    expect(result).toBe(1);
    expect(touched).toBe(false);
    expect(messages.join("")).toContain("kept");
});

test("POSIX eviction still accepts an empty process list", async () => {
    for (const platform of ["darwin", "linux"] as const) {
        expect(await evictHome("candidate", { write: () => {} }, {
            platform,
            processesUsingHome: () => [],
            signalProcess: () => { throw new Error("unexpected signal"); },
        })).toBe(0);
    }
});
