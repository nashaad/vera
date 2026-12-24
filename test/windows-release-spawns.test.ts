import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { residentHostEntrypoint, residentHostSpawnSpec } from "../clients/host/launch.ts";
import { sessionWorkerSpawnSpec } from "../src/host/pool/worker-launch.ts";
import { residentWorkerEntrypoint, residentWorkerSpawnCommand } from "../src/host/worker/handle.ts";
import { residentSupervisorEntrypoint, residentSupervisorSpawnCommand } from "../src/host/worker-supervisor-handle.ts";
import { pageServerLaunch, residentPageServerEntrypoint } from "../src/host/page-server-process.ts";

describe("release process spawns", () => {
    test("@core Windows runs each entry directly with packed Bun", () => {
        const root = mkdtempSync(join(tmpdir(), "vera release with spaces-"));
        try {
            const bun = join(root, "bun.exe");
            writeFileSync(bun, "");
            const flags = ["--no-env-file", `--config=${join(root, "bunfig.toml")}`];
            expect(residentHostSpawnSpec(root, true, "default", "win32")).toEqual({ command: bun, args: [...flags, join(root, "clients/host/main.ts"), "--pool"] });
            expect(residentHostSpawnSpec(root, true, "single", "win32").args).toEqual([...flags, join(root, "clients/host/main.ts"), "--single-process"]);
            expect(sessionWorkerSpawnSpec(root, "win32")).toEqual({ command: bun, args: [...flags, join(root, "clients/host/session-worker.ts")] });
            expect(residentWorkerSpawnCommand(root, "win32")).toEqual([bun, ...flags, join(root, "src/host/worker/entry.ts")]);
            expect(residentSupervisorSpawnCommand(root, "win32")).toEqual([bun, ...flags, join(root, "src/host/worker-supervisor.ts")]);
            expect(pageServerLaunch({ root }, "win32")).toEqual({ command: [bun, ...flags, join(root, "src/page-server/main.ts")], assets: join(root, "annex") });
            expect(pageServerLaunch({ root, command: ["custom"], assets: "assets" }, "win32")).toEqual({ command: ["custom"], assets: "assets" });
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("@core Windows launches all roles from source when a stamped root has no Bun", () => {
        const root = mkdtempSync(join(tmpdir(), "vera release fallback-"));
        try {
            writeFileSync(join(root, "manifest.json"), "{}");
            const warnings: string[] = [];
            const warn = (message: string) => { warnings.push(message); };
            expect(residentHostSpawnSpec(root, true, "default", "win32", warn)).toEqual({ command: process.execPath, args: [residentHostEntrypoint(), "--pool"] });
            expect(sessionWorkerSpawnSpec(root, "win32", warn)).toEqual({ command: process.execPath, args: [fileURLToPath(new URL("../clients/host/session-worker.ts", import.meta.url))] });
            expect(residentWorkerSpawnCommand(root, "win32", warn)).toEqual([process.execPath, residentWorkerEntrypoint()]);
            expect(residentSupervisorSpawnCommand(root, "win32", warn)).toEqual([process.execPath, residentSupervisorEntrypoint()]);
            expect(pageServerLaunch({ root, warn }, "win32")).toEqual({ command: [process.execPath, residentPageServerEntrypoint()], assets: join(root, "annex") });
            expect(warnings).toHaveLength(5);
            for (const [index, role] of ["host", "sessionWorker", "worker", "supervisor", "pageServer"].entries()) {
                expect(warnings[index]).toContain(root);
                expect(warnings[index]).toContain(role);
            }
            expect(pageServerLaunch({ root, command: ["custom"], warn }, "win32").command).toEqual(["custom"]);
            expect(warnings).toHaveLength(5);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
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
                expect(pageServerLaunch({ root }, platform)).toEqual({ command: [join(root, "vera-page-server")], assets: join(root, "annex") });
            }
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
