#!/usr/bin/env bun

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { assertDistinctSockets, cloneVeraHome } from "../src/host/home-clone.ts";
import { checkpointStoresThroughHost } from "../src/host/store-checkpoint-client.ts";
import { trialPreflight } from "./dev-desktop-preflight.ts";
import { desktopFactorySocket } from "./dev-desktop-socket.ts";
import {
    candidateBuildId,
    candidateHomePath,
    candidateLaunchEnv,
    dropClonedSchedules,
    factoryHomePath,
    liftCloneHome,
    quarantineUnknownHomeEntries,
    scrubWindowsForeignHostIdentity,
    stopOtherBuildHost,
} from "./dev-tui.ts";
import { useTrialSampleFolder } from "./trial-sample-folder.ts";
import { selectDevWorktree, type DevWorktreeSelection } from "./dev-worktree.ts";

let selection: DevWorktreeSelection;
try {
    selection = selectDevWorktree(process.argv.slice(2), process.cwd(), "dev:desktop");
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
}
if (selection.named) {
    const launched = spawnSync(process.execPath, [join(selection.root, "scripts", "dev-desktop.ts"), ...selection.args], {
        cwd: selection.root,
        stdio: "inherit",
    });
    process.exit(launched.status ?? 1);
}
const { root, args } = selection;
const homeOnly = args.includes("--home-only");
const skipBuild = args.includes("--no-build");
const sourceHome = factoryHomePath(root);
const home = candidateHomePath(root);
const buildId = candidateBuildId(root);

if (!existsSync(home)) {
    if (!existsSync(sourceHome)) {
        console.error(
            `Factory home is missing at ${sourceHome}. `
            + "Synthesize it with bun run factory:home.",
        );
        process.exit(1);
    }
    mkdirSync(dirname(home), { recursive: true, mode: 0o700 });
    await cloneVeraHome({ sourceHome, destinationHome: home });
    if (process.platform === "win32") {
        try {
            const pipe = await desktopFactorySocket(sourceHome, "win32");
            if (pipe !== undefined) await checkpointStoresThroughHost(pipe, join(home, "runtime"));
        } catch (error) {
            rmSync(home, { recursive: true, force: true });
            console.error(
                `Checkpoint failed; clone refused: ${error instanceof Error ? error.message : String(error)}`,
            );
            process.exit(1);
        }
    } else {
    const dailySocket = join(sourceHome, "runtime", "host.sock");
    if (existsSync(dailySocket)) {
        try {
            await checkpointStoresThroughHost(dailySocket, join(home, "runtime"));
        } catch (error) {
            console.error(
                `Checkpoint failed; clone refused: ${error instanceof Error ? error.message : String(error)}`,
            );
            process.exit(1);
        }
    }
    }
    dropClonedSchedules(home);
}
const lifted = liftCloneHome(home);
if (lifted) dropClonedSchedules(home);
if (!lifted && process.platform === "win32") scrubWindowsForeignHostIdentity(home, sourceHome);
quarantineUnknownHomeEntries(home);
assertDistinctSockets(home, sourceHome);

console.log(`Home: ${home}`);
console.log(`Build: ${buildId}`);
console.log(`CLI: ${join(root, "clients", "cli", "main.ts")}`);

if (homeOnly) {
    await useTrialSampleFolder(home);
    process.exit(0);
}

const stopped = await stopOtherBuildHost(home, buildId, process.stderr);
if (stopped !== 0) process.exit(stopped);
// A running older host must be gone before its session files are rewritten.
await useTrialSampleFolder(home);

if (!skipBuild) {
    const built = spawnSync(process.execPath, [join(root, "clients", "desktop", "build.ts")], {
        cwd: root,
        stdio: "inherit",
    });
    if (built.status !== 0) process.exit(built.status ?? 1);
    // Without the packed page server page the host reports page server: failed and no extension page opens.
    const packed = spawnSync(process.execPath, ["run", "pack:web"], { cwd: root, stdio: "inherit" });
    if (packed.status !== 0) {
        console.error("The page files did not build: bun run pack:web");
        process.exit(packed.status ?? 1);
    }
    const editor = join(root, "dev", "notes-preview");
    const steps = existsSync(join(editor, "node_modules")) ? [["run", "build"]] : [["install", "--frozen-lockfile"], ["run", "build"]];
    for (const step of steps) {
        const ran = spawnSync(process.execPath, step, { cwd: editor, stdio: "inherit" });
        if (ran.status !== 0) {
            console.error(`The Notes editor pane did not build: bun ${step.join(" ")} in ${editor}`);
            process.exit(ran.status ?? 1);
        }
    }
}

let electron: string;
try {
    electron = createRequire(join(root, "clients", "desktop", "package.json"))("electron") as string;
} catch {
    console.error("Electron is not installed. Run: bun run worktree:setup");
    process.exit(1);
}

if (!args.includes("--skip-preflight")) {
    const problems = trialPreflight(root, electron);
    if (problems.length > 0) {
        for (const problem of problems) console.error(`Preflight: ${problem}`);
        console.error("Fix these, or pass --skip-preflight to launch anyway.");
        process.exit(1);
    }
}

const env = candidateLaunchEnv(home, root, buildId);
env.VERA_DESKTOP_DEV_CLI = join(root, "clients", "cli", "main.ts");
env.VERA_DESKTOP_BUN = process.execPath;

const child = spawn(electron, [join(root, "clients", "desktop")], {
    cwd: root,
    env,
    stdio: "inherit",
});
child.once("exit", (code, signal) => {
    if (signal !== null) process.exit(1);
    process.exit(code ?? 1);
});
