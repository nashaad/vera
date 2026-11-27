import { expect, test } from "bun:test";
import { tarMemberSpawnOptions } from "./desktop-packages.ts";

test("@core desktop tar member spawn preserves stdio on each platform", () => {
    expect(tarMemberSpawnOptions("win32")).toEqual({
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
    });
    expect(tarMemberSpawnOptions("darwin")).toEqual({
        stdio: ["ignore", "pipe", "ignore"],
    });
});
