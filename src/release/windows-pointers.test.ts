import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { windowsLauncherText, writeWindowsLauncher, writeWindowsReleaseLink } from "./activate.ts";
import { launcherPath, userHome, windowsReleaseLinkBuildId } from "./layout.ts";
import { releaseSourceEntries, windowsReleaseSpawnSpec, writeSelfContainedWrappers } from "./wrappers.ts";

describe("Windows release pointers", () => {
    test("launcher and junction target choices", () => {
        expect(userHome("win32", { USERPROFILE: "C:\\Crow", HOME: "/other" })).toBe("C:\\Crow");
        expect(userHome("win32", { HOME: "C:\\Home" })).toBe("C:\\Home");
        expect(userHome("linux", { USERPROFILE: "C:\\Crow", HOME: "/other" })).toBe("/other");
        expect(launcherPath("/prefix", "win32")).toBe(join("/prefix", "bin", "vera.cmd"));
        expect(launcherPath("/prefix", "darwin")).toBe(join("/prefix", "bin", "vera"));
        expect(launcherPath("/prefix", "linux")).toBe(join("/prefix", "bin", "vera"));
        expect(windowsReleaseLinkBuildId("C:\\Users\\Crow\\releases\\vera-123", "c:\\users\\crow\\releases")).toBe("vera-123");
        expect(windowsReleaseLinkBuildId("C:\\other\\vera-123", "C:\\Users\\Crow\\releases")).toBeUndefined();
        expect(windowsLauncherText()).toContain('"%release%\\bun.exe" --no-env-file "--config=%release%\\bunfig.toml" "%release%\\clients\\cli\\main.ts" %*');
        expect(windowsLauncherText()).toContain('setlocal DisableDelayedExpansion\r\n');
        expect(windowsLauncherText()).toContain('.current.previous');
        expect(windowsLauncherText()).toEndWith('"%release%\\bun.exe" --no-env-file "--config=%release%\\bunfig.toml" "%release%\\clients\\cli\\main.ts" %* & call exit /b %%errorlevel%%\r\n');
        expect(windowsReleaseSpawnSpec("/release", "host", ["--pool"])).toEqual({
            executable: join("/release", "bun.exe"),
            args: ["--no-env-file", `--config=${join("/release", "bunfig.toml")}`, join("/release", "clients", "host", "main.ts"), "--pool"],
        });
    });

    test("does not rewrite an unchanged Windows launcher", () => {
        const prefix = mkdtempSync(join(tmpdir(), "vera-launcher-"));
        try {
            writeWindowsLauncher(prefix);
            const path = launcherPath(prefix, "win32");
            utimesSync(path, 1, 1);
            writeWindowsLauncher(prefix);
            expect(statSync(path).mtimeMs).toBe(1000);
            writeFileSync(path, "old launcher");
            writeWindowsLauncher(prefix);
            expect(readFileSync(path, "utf8")).toBe(windowsLauncherText());
        } finally {
            rmSync(prefix, { recursive: true, force: true });
        }
    });

    test("creates junction before replacing current and retains prior link", () => {
        const calls: string[] = [];
        writeWindowsReleaseLink("/share/current", "vera-new", "/share", {
            exists: () => true,
            symlink: ((target: string, path: string, type: string) => { calls.push(`link:${target}:${path}:${type}`); }) as never,
            rename: ((from: string, to: string) => { calls.push(`rename:${from}:${to}`); }) as never,
            remove: ((path: string) => { calls.push(`remove:${path}`); }) as never,
        });
        expect(calls[1]).toContain(`link:${resolve("/share", "releases", "vera-new")}:`);
        expect(calls[1]).toEndWith(":junction");
        expect(calls[3]).toBe(`rename:/share/current:${join("/share", ".current.previous")}`);
        expect(calls[4]).toContain(":/share/current");
    });

    test("restores previous junction when replacement fails", () => {
        const calls: string[] = [];
        expect(() => writeWindowsReleaseLink("/share/current", "vera-new", "/share", {
            exists: () => true,
            symlink: (() => {}) as never,
            rename: ((from: string, to: string) => {
                calls.push(`${from}:${to}`);
                if (from.includes(`.${process.pid}`)) throw Object.assign(new Error("denied"), { code: "EINVAL" });
            }) as never,
            remove: (() => {}) as never,
        })).toThrow("denied");
        expect(calls).toContain(`${join("/share", ".current.previous")}:/share/current`);
    });

    test("preserves the backup when current is absent on the next activation", () => {
        const removed: string[] = [];
        const renamed: string[] = [];
        writeWindowsReleaseLink("/share/current", "vera-new", "/share", {
            exists: () => false,
            symlink: (() => {}) as never,
            rename: ((from: string, to: string) => { renamed.push(`${from}:${to}`); }) as never,
            remove: ((path: string) => { removed.push(path); }) as never,
        });
        expect(removed).not.toContain(join("/share", ".current.previous"));
        expect(renamed).toHaveLength(1);
        expect(renamed[0]).toEndWith(":/share/current");
    });

    test("Windows writes no wrappers and Unix wrappers remain identical", () => {
        const root = mkdtempSync(join(tmpdir(), "vera-wrappers-"));
        try {
            writeSelfContainedWrappers(root, "win32");
            expect(readdirSync(root)).toEqual([]);
            writeSelfContainedWrappers(root, "darwin");
            const before = Object.fromEntries(readdirSync(root).map((name) => [name, readFileSync(join(root, name), "utf8")]));
            writeSelfContainedWrappers(root, "linux");
            const after = Object.fromEntries(readdirSync(root).map((name) => [name, readFileSync(join(root, name), "utf8")]));
            expect(after).toEqual(before);
            expect(releaseSourceEntries(root).host).toBe(join(root, "clients", "host", "main.ts"));
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
