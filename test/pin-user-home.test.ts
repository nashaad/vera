import { expect, test } from "bun:test";
import { userHome } from "../src/release/layout.ts";
import { pinUserHome } from "./pin-home.ts";

test("@core test home pins Windows user profile", () => {
    const env: NodeJS.ProcessEnv = { HOME: "old-home", USERPROFILE: "old-profile" };
    pinUserHome("test-home", "win32", env);
    expect(env.HOME).toBe("test-home");
    expect(env.USERPROFILE).toBe("test-home");
    expect(userHome("win32", env)).toBe("test-home");
});

test("@core test home leaves non-Windows profile unchanged", () => {
    const env: NodeJS.ProcessEnv = { USERPROFILE: "old-profile" };
    pinUserHome("test-home", "darwin", env);
    expect(env.HOME).toBe("test-home");
    expect(env.USERPROFILE).toBe("old-profile");
});
