import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { recoverCurrentJunction } from "./activate.ts";
import { cleanDesktopPackages } from "./desktop-package-gc.ts";
import { retryWindowsFileOperation } from "./windows-retry.ts";
import {
    defaultInstallPrefix,
    currentReleaseBuildId,
    currentSymlinkPath,
    releasesDirectory,
    factorySymlinkPath,
    rollbackLinkToRead,
    rollbackReleaseBuildId,
    windowsReleaseLinkBuildId,
} from "./layout.ts";

export interface GcOptions {
    readonly onHeld?: (reason: string) => void;
    readonly listProcessExecutables?: () => readonly string[];
    readonly platform?: NodeJS.Platform;
    readonly removeWindowsRelease?: (path: string) => void;
    readonly renameWindowsRelease?: (from: string, to: string) => void;
}

export function processExecutables(): readonly string[] {
    if (process.platform === "linux") {
        readlinkSync("/proc/self/exe");
        return readdirSync("/proc", { withFileTypes: true })
            .filter((entry) => /^\d+$/.test(entry.name))
            .flatMap((entry) => {
                try { return [readlinkSync(join("/proc", entry.name, "exe"))]; } catch { return []; }
            });
    }
    if (process.platform === "darwin") {
        const result = spawnSync("lsof", ["-nP", "-w", "-d", "txt", "-Fn"], {
            encoding: "utf8",
            maxBuffer: 64 * 1024 * 1024,
        });
        if (result.error || result.status !== 0) {
            throw new Error(`Cannot inspect running processes: ${result.error?.message ?? `lsof exited ${result.status}`}`);
        }
        return result.stdout.split("\n").filter((line) => line.startsWith("n")).map((line) => line.slice(1));
    }
    throw new Error("Cannot inspect running processes: unsupported platform");
}

function inUse(paths: readonly string[], roots: readonly string[], name: string): boolean {
    return paths.some((path) => roots.some((root) => {
        const relative = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : "";
        return relative.startsWith(`${name}/`) || (
            relative.startsWith(`.gc-${name}-`) && relative.includes("/")
        );
    }));
}

function buildTime(path: string): number {
    try {
        const manifest = JSON.parse(readFileSync(join(path, "manifest.json"), "utf8")) as { built_at?: unknown };
        if (typeof manifest.built_at === "string") {
            const time = Date.parse(manifest.built_at);
            if (Number.isFinite(time)) return time;
        }
    } catch {
    }
    return statSync(path).mtimeMs;
}

function restoreRelease(temporary: string, path: string): void {
    if (existsSync(path)) throw new Error(`${path} already exists`);
    renameSync(temporary, path);
}

function linkTarget(path: string, root: string): string | undefined {
    try {
        const target = resolve(dirname(path), readlinkSync(path));
        return dirname(target) === root ? basename(target) : undefined;
    } catch {
        return undefined;
    }
}

// Removing host builds also leaves their desktop packages without a host.
export function gcReleases(
    prefix = defaultInstallPrefix(),
    options: GcOptions = {},
): readonly string[] {
    recoverCurrentJunction(prefix, options.platform);
    const removed = sweepReleases(prefix, options);
    try {
        cleanDesktopPackages(prefix, { onHeld: options.onHeld });
    } catch (error) {
        options.onHeld?.(`Desktop package cleanup failed: ${String(error)}`);
    }
    return removed;
}

function sweepReleases(prefix: string, options: GcOptions): readonly string[] {
    const root = resolve(releasesDirectory(prefix));
    if (!existsSync(root)) {
        return [];
    }
    const entries = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => ({ name: entry.name, time: buildTime(join(root, entry.name)) }))
        .sort((a, b) => b.time - a.time || a.name.localeCompare(b.name));
    const kept = new Set(entries.slice(0, 3).map((entry) => entry.name));
    kept.add(linkTarget(currentSymlinkPath(prefix), root) ?? "");
    kept.add(linkTarget(rollbackLinkToRead(prefix), root) ?? "");
    kept.add(linkTarget(factorySymlinkPath(prefix), root) ?? "");
    const removed: string[] = [];
    if ((options.platform ?? process.platform) === "win32") {
        kept.add(currentReleaseBuildId(prefix, "win32") ?? "");
        kept.add(rollbackReleaseBuildId(prefix, "win32") ?? "");
        try {
            kept.add(windowsReleaseLinkBuildId(readlinkSync(join(dirname(root), ".current.previous")), root) ?? "");
        } catch { }
        const windowsKept = new Set([...kept].map((name) => name.toLowerCase()));
        const remove = options.removeWindowsRelease ?? ((target: string) => rmSync(target, { recursive: true, force: false }));
        for (const entry of readdirSync(root, { withFileTypes: true })) {
            if (!entry.isDirectory() || !entry.name.startsWith(".windows-gc-")) continue;
            const trash = join(root, entry.name);
            try {
                retryWindowsFileOperation(() => remove(trash), "win32");
            } catch (error) {
                options.onHeld?.(`Could not remove ${trash}: ${String(error)}`);
            }
        }
        for (const { name } of entries) {
            if (windowsKept.has(name.toLowerCase())) continue;
            const path = join(root, name);
            const trash = join(root, `.windows-gc-${randomUUID()}`);
            try {
                retryWindowsFileOperation(() => (options.renameWindowsRelease ?? renameSync)(path, trash), "win32");
            } catch (error) {
                options.onHeld?.(`Could not remove ${path}: ${String(error)}`);
                continue;
            }
            try {
                retryWindowsFileOperation(() => remove(trash), "win32");
                removed.push(name);
            } catch (error) {
                options.onHeld?.(`Could not remove ${trash}: ${String(error)}`);
            }
        }
        return removed;
    }
    let processes: readonly string[];
    let roots: readonly string[];
    const listProcesses = options.listProcessExecutables ?? processExecutables;
    try {
        roots = [root, realpathSync(root)];
        processes = listProcesses();
    } catch (error) {
        options.onHeld?.(String(error));
        return removed;
    }
    for (const { name } of entries) {
        const path = join(root, name);
        const temporary = join(root, `.gc-${name}-${process.pid}`);
        if (kept.has(name) || inUse(processes, roots, name)) continue;
        try {
            if (existsSync(temporary)) throw new Error(`${temporary} already exists`);
            renameSync(path, temporary);
        } catch (error) {
            options.onHeld?.(`Could not remove ${path}: ${String(error)}`);
            continue;
        }
        try {
            processes = listProcesses();
        } catch (error) {
            try { restoreRelease(temporary, path); } catch (restore) {
                options.onHeld?.(`Could not restore ${path}: ${String(restore)}`);
            }
            options.onHeld?.(String(error));
            break;
        }
        if (inUse(processes, roots, name)) {
            try { restoreRelease(temporary, path); } catch (error) {
                options.onHeld?.(`Could not restore ${path}: ${String(error)}`);
            }
            continue;
        }
        try {
            rmSync(temporary, { recursive: true, force: false });
            removed.push(name);
        } catch (error) {
            options.onHeld?.(`Could not remove ${temporary}: ${String(error)}`);
        }
    }
    return removed;
}
