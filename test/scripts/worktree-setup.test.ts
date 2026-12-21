import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { sidecarGuardRelativePath } from "../../src/sidecar-guard-path.ts";
import { desktopDependenciesInstalled, electronAppInstalled, sidecarGuardBuilt, worktreeSetupSteps } from "../../scripts/worktree-setup.ts";

const desktopElectron = (root: string) => join(root, "clients", "desktop", "node_modules", "electron");

interface CheckoutOptions {
    readonly desktopElectron?: boolean;
    readonly electronPathFile?: boolean;
    readonly electronApp?: boolean;
    readonly rootElectron?: boolean;
}

const EXECUTABLE = "Electron.app/Contents/MacOS/Electron";

function checkout(options: CheckoutOptions): string {
    const root = mkdtempSync(join(tmpdir(), "vera-worktree-setup-"));
    if (options.desktopElectron === true) {
        writeElectron(desktopElectron(root));
    }
    if (options.electronPathFile === true) {
        writeFileSync(join(desktopElectron(root), "path.txt"), EXECUTABLE);
    }
    if (options.electronApp === true) {
        const executable = join(desktopElectron(root), "dist", EXECUTABLE);
        mkdirSync(dirname(executable), { recursive: true });
        writeFileSync(executable, "");
    }
    if (options.rootElectron === true) {
        writeElectron(join(root, "node_modules", "electron"));
    }
    return root;
}

function writeElectron(directory: string): void {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "package.json"), "{}\n");
}

test("setup installs the desktop package and unpacks Electron when the package is missing", () => {
    const root = checkout({});
    try {
        const steps = worktreeSetupSteps(root);
        expect(steps.map((step) => step.directory)).toEqual([root, join(root, "clients", "desktop"), desktopElectron(root), root]);
        const install = ["install", "--frozen-lockfile"];
        expect(steps.map((step) => step.args)).toEqual([install, install, ["install.js"], ["run", "scripts/build-sidecar-guard.ts"]]);
        expect(desktopDependenciesInstalled(root)).toBe(false);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("setup skips the desktop install and the unpack when Electron is complete", () => {
    const root = checkout({ desktopElectron: true, electronPathFile: true, electronApp: true });
    try {
        const guard = join(root, sidecarGuardRelativePath(process.platform, process.arch));
        mkdirSync(dirname(guard), { recursive: true });
        writeFileSync(guard, "");
        expect(worktreeSetupSteps(root).map((step) => step.directory)).toEqual([root]);
        expect(sidecarGuardBuilt(root)).toBe(true);
        expect(desktopDependenciesInstalled(root)).toBe(true);
        expect(electronAppInstalled(root)).toBe(true);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a path.txt whose executable is missing does not count as an unpacked app", () => {
    const root = checkout({ desktopElectron: true, electronPathFile: true });
    try {
        expect(electronAppInstalled(root)).toBe(false);
        expect(worktreeSetupSteps(root).map((step) => step.directory)).toEqual([root, desktopElectron(root), root]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("setup unpacks Electron again when the package is installed but its app is not", () => {
    const root = checkout({ desktopElectron: true });
    try {
        const steps = worktreeSetupSteps(root);
        expect(steps.map((step) => step.directory)).toEqual([root, desktopElectron(root), root]);
        expect(steps.at(-2)?.args).toEqual(["install.js"]);
        expect(electronAppInstalled(root)).toBe(false);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a root electron install does not count as the desktop package's dependencies", () => {
    const root = checkout({ rootElectron: true });
    try {
        expect(desktopDependenciesInstalled(root)).toBe(false);
        const directories = worktreeSetupSteps(root).map((step) => step.directory);
        expect(directories).toEqual([root, join(root, "clients", "desktop"), desktopElectron(root), root]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
