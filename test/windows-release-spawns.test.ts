import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { residentHostSpawnSpec } from "../clients/host/launch.ts";
import { sessionWorkerSpawnSpec } from "../src/host/pool/worker-launch.ts";
import { residentWorkerSpawnCommand } from "../src/host/worker/handle.ts";
import { residentSupervisorSpawnCommand } from "../src/host/worker-supervisor-handle.ts";
import { annexLaunch } from "../src/host/annex-process.ts";

describe("release process spawns", () => {
    test("Windows runs each entry directly with packed Bun", () => {
        const root = join("release with spaces", "build");
        const bun = join(root, "bun.exe");
        expect(residentHostSpawnSpec(root, true, "default", "win32")).toEqual({ command: bun, args: [join(root, "clients/host/main.ts"), "--pool"] });
        expect(residentHostSpawnSpec(root, true, "single", "win32").args).toEqual([join(root, "clients/host/main.ts"), "--single-process"]);
        expect(sessionWorkerSpawnSpec(root, "win32")).toEqual({ command: bun, args: [join(root, "clients/host/session-worker.ts")] });
        expect(residentWorkerSpawnCommand(root, "win32")).toEqual([bun, join(root, "src/host/worker/entry.ts")]);
        expect(residentSupervisorSpawnCommand(root, "win32")).toEqual([bun, join(root, "src/host/worker-supervisor.ts")]);
        expect(annexLaunch({ root }, "win32")).toEqual({ command: [bun, join(root, "src/annex/main.ts")], assets: join(root, "annex") });
        expect(annexLaunch({ root, command: ["custom"], assets: "assets" }, "win32")).toEqual({ command: ["custom"], assets: "assets" });
    });

    test("macOS and Linux retain wrapper commands", () => {
        const root = mkdtempSync(join(tmpdir(), "vera-spawns-"));
        try {
            for (const name of ["host", "session-worker", "worker", "vera-supervisor"]) writeFileSync(join(root, name), "");
            for (const platform of ["darwin", "linux"] as const) {
                expect(residentHostSpawnSpec(root, true, "default", platform)).toEqual({ command: join(root, "host"), args: ["--pool"] });
                expect(sessionWorkerSpawnSpec(root, platform)).toEqual({ command: join(root, "session-worker"), args: [] });
                expect(residentWorkerSpawnCommand(root, platform)).toEqual([join(root, "worker")]);
                expect(residentSupervisorSpawnCommand(root, platform)).toEqual([join(root, "vera-supervisor")]);
                expect(annexLaunch({ root }, platform)).toEqual({ command: [join(root, "vera-annex")], assets: join(root, "annex") });
            }
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
