import { expect, test } from "bun:test";
import { residentHostWindowsSpawnOptions } from "../../clients/host/launch.ts";

test("resident host hides its console only on Windows", () => {
    expect(residentHostWindowsSpawnOptions("win32")).toEqual({ windowsHide: true });
    expect(residentHostWindowsSpawnOptions("darwin")).toEqual({});
    expect(residentHostWindowsSpawnOptions("linux")).toEqual({});
});
