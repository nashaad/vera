import { expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCommandHook } from "../src/extensions/command-hook.ts";
import type { PreToolUseHook } from "../src/sdk/hooks.ts";

test("a missing Windows command hook names its file before spawn", async () => {
    const missing = join(tmpdir(), `vera-missing-hook-${crypto.randomUUID()}.cmd`);
    const hook = createCommandHook({ phase: "pre_tool_use", argv: [missing] }, { platform: "win32" }) as PreToolUseHook;
    try {
        await hook({ type: "pre_tool_use" } as never);
        throw new Error("expected missing file");
    } catch (error) {
        expect((error as NodeJS.ErrnoException).code).toBe("ENOENT");
        expect((error as Error).message).toContain(missing);
    }
});
