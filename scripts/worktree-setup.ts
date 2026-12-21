#!/usr/bin/env bun

// A root install does not cover clients/desktop, whose own package holds
// Electron: its types for the typecheck and its app for trials.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { sidecarGuardRelativePath } from "../src/sidecar-guard-path.ts";

const ELECTRON_DIRECTORY = join("clients", "desktop", "node_modules", "electron");
const ELECTRON_PACKAGE = join(ELECTRON_DIRECTORY, "package.json");
// Electron's install script writes path.txt, the app's executable inside dist, after it has unpacked the app.
const ELECTRON_PATH_FILE = join(ELECTRON_DIRECTORY, "path.txt");

export interface WorktreeSetupStep {
    readonly description: string;
    readonly directory: string;
    readonly command: string;
    readonly args: readonly string[];
}

export function desktopDependenciesInstalled(root: string): boolean {
    return existsSync(join(root, ELECTRON_PACKAGE));
}

export function electronAppInstalled(root: string): boolean {
    const pathFile = join(root, ELECTRON_PATH_FILE);
    if (!existsSync(pathFile)) return false;
    const executable = readFileSync(pathFile, "utf8").trim();
    return executable !== "" && existsSync(join(root, ELECTRON_DIRECTORY, "dist", executable));
}

export function sidecarGuardBuilt(root: string): boolean {
    return existsSync(join(root, sidecarGuardRelativePath(process.platform, process.arch)));
}

export function worktreeSetupSteps(root: string): WorktreeSetupStep[] {
    const steps: WorktreeSetupStep[] = [{
        description: "Installing the root dependencies.",
        directory: root,
        command: process.execPath,
        args: ["install", "--frozen-lockfile"],
    }];
    if (!desktopDependenciesInstalled(root)) {
        steps.push({
            description: "Installing the desktop dependencies.",
            directory: join(root, "clients", "desktop"),
            command: process.execPath,
            args: ["install", "--frozen-lockfile"],
        });
    }
    if (!electronAppInstalled(root)) {
        // Under Node 26 Electron's install script stops after the first file it unzips; under Bun it unpacks the app.
        steps.push({
            description: "Unpacking the Electron app.",
            directory: join(root, ELECTRON_DIRECTORY),
            command: process.execPath,
            args: ["install.js"],
        });
    }
    if (!sidecarGuardBuilt(root)) {
        steps.push({
            description: "Building the sidecar guard.",
            directory: root,
            command: process.execPath,
            args: ["run", "scripts/build-sidecar-guard.ts"],
        });
    }
    return steps;
}

if (import.meta.main) {
    const root = resolve(import.meta.dir, "..");
    console.log(`Worktree: ${root}`);
    for (const step of worktreeSetupSteps(root)) {
        console.log(step.description);
        const result = spawnSync(step.command, [...step.args], {
            cwd: step.directory,
            stdio: "inherit",
        });
        if (result.status !== 0) {
            const status = result.status === null ? "without a status" : `with ${result.status}`;
            console.error(`Setup stopped: a step in ${step.directory} exited ${status}.`);
            process.exit(result.status ?? 1);
        }
    }
    if (!desktopDependenciesInstalled(root)) {
        console.error(`The desktop dependencies are still missing at ${join(root, ELECTRON_PACKAGE)}.`);
        process.exit(1);
    }
    if (!electronAppInstalled(root)) {
        console.error(`The Electron app is still missing from ${join(root, ELECTRON_DIRECTORY, "dist")}.`);
        process.exit(1);
    }
    console.log("Dependencies are installed.");
}
