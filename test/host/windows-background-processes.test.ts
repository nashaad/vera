import { expect, test } from "bun:test";
import type { SpawnOptions } from "node:child_process";
import { pageServerSpawnOptions } from "../../src/host/page-server-process.ts";
import { sessionWorkerSpawnOptions } from "../../src/host/pool/supervisor.ts";
import { residentHostWindowsSpawnOptions } from "../../clients/host/launch.ts";

test("@core session worker background spawn options follow the platform", () => {
    const base: SpawnOptions = { cwd: process.cwd(), env: { ...process.env, VERA_HOME: "/home/test" }, stdio: ["ignore", "ignore", "pipe"] };
    expect(sessionWorkerSpawnOptions("/home/test", "win32")).toEqual({ ...base, windowsHide: true });
    expect(sessionWorkerSpawnOptions("/home/test", "darwin")).toEqual(base);
    expect(sessionWorkerSpawnOptions("/home/test", "linux")).toEqual(base);
});

test("@core page server background spawn options follow the platform", () => {
    const base: SpawnOptions = { argv0: "vera-page-server", stdio: ["pipe", "pipe", "pipe"], env: { ...process.env } };
    expect(pageServerSpawnOptions("win32")).toEqual({ ...base, windowsHide: true });
    expect(pageServerSpawnOptions("darwin")).toEqual(base);
    expect(pageServerSpawnOptions("linux")).toEqual(base);
});

test("@core resident host background spawn options follow the platform", () => {
    expect(residentHostWindowsSpawnOptions("win32")).toEqual({ windowsHide: true });
    expect(residentHostWindowsSpawnOptions("darwin")).toEqual({});
    expect(residentHostWindowsSpawnOptions("linux")).toEqual({});
});
