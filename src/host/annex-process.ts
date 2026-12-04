import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { backgroundWindowsSpawnOptions } from "../windows-background-spawn.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
    childReleaseRoot,
    packedAnnexRoot,
    RELEASE_ANNEX_NAME,
    checkoutPackRoot,
    sourceCheckoutRoot,
    releaseBinaryPath,
} from "../release/layout.ts";
import { windowsReleaseLaunch } from "../release/wrappers.ts";
import { releaseLaunchWarning } from "./release-launch-warning.ts";
import { defaultVeraHomeDirectory } from "../profile-paths.ts";
import { saveAnnexPort, wantedAnnexPort } from "./annex-port.ts";

const LISTEN_DEADLINE_MS = 10_000;
const STOP_GRACE_MS = 2_000;
const STARTUP_OUTPUT_LIMIT = 8_192;

export interface AnnexProcess {
    readonly url: string;
    readonly pid: number;
    readonly port: number;
    /** The port this home wanted, when something else held it for this run. */
    readonly busyPort: number | undefined;
    close(): Promise<void>;
}

export interface StartAnnexProcessOptions {
    readonly home: string;
    readonly assets?: string;
    /** Extension directories that contribute annex pages. */
    readonly extensionDirectories?: readonly string[];
    /** Page servers call their extension's host handlers through it. */
    readonly hostSocketPath?: string;
    readonly extensionCallCredential?: string;
    readonly command?: readonly string[];
    /** The home that may use the default port. Defaults to the one used without VERA_HOME. */
    readonly defaultHome?: string;
    readonly onExit?: (reason: string) => void;
}

export interface AnnexLaunchOptions {
    readonly root: string | undefined;
    readonly checkoutRoot?: string;
    readonly command?: readonly string[];
    readonly assets?: string;
    readonly warn?: (message: string) => void;
}

export interface AnnexLaunch {
    readonly command: readonly string[];
    readonly assets: string;
}

export function residentAnnexEntrypoint(): string {
    return fileURLToPath(new URL("../annex/main.ts", import.meta.url));
}

// An undefined root runs the checkout's annex, which serves the page `bun run pack:web` builds.
export function annexLaunch(options: AnnexLaunchOptions, platform: NodeJS.Platform = process.platform): AnnexLaunch {
    if (options.root !== undefined) {
        if (platform === "win32") {
            let command = options.command;
            if (command === undefined) {
                const spec = windowsReleaseLaunch(options.root, "annex", [], residentAnnexEntrypoint(), { warn: options.warn });
                command = [spec.executable, ...spec.args];
            }
            return {
                command,
                assets: options.assets ?? packedAnnexRoot(options.root),
            };
        }
        return {
            command: options.command
                ?? [releaseBinaryPath(RELEASE_ANNEX_NAME, options.root)],
            assets: options.assets ?? packedAnnexRoot(options.root),
        };
    }
    const checkoutRoot = options.checkoutRoot ?? sourceCheckoutRoot();
    const checkoutAssets = join(checkoutPackRoot(checkoutRoot), "annex");
    if (
        options.assets === undefined
        && !existsSync(join(checkoutAssets, "index.html"))
    ) {
        throw new Error(
            "This checkout has no built annex page. Run `bun run pack:web` in "
                + checkoutRoot
                + ".",
        );
    }
    return {
        command: options.command ?? [process.execPath, residentAnnexEntrypoint()],
        assets: options.assets ?? checkoutAssets,
    };
}

export function annexSpawnOptions(platform: NodeJS.Platform = process.platform): SpawnOptions {
    return {
        argv0: "vera-annex",
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env },
        ...backgroundWindowsSpawnOptions(platform),
    };
}

export async function startAnnexProcess(
    options: StartAnnexProcessOptions,
): Promise<AnnexProcess> {
    const launch = annexLaunch({
        root: childReleaseRoot(),
        command: options.command,
        assets: options.assets,
        warn: releaseLaunchWarning(options.home),
    });
    const executable = launch.command;
    const [bin, ...prefix] = executable;
    const wanted = wantedAnnexPort(
        options.home,
        options.defaultHome ?? defaultVeraHomeDirectory(),
    );
    const args = [
        ...prefix,
        "--home",
        options.home,
        "--port",
        String(wanted.port ?? 0),
        "--any-port-if-busy",
        "--assets",
        launch.assets,
        ...(options.extensionDirectories ?? []).flatMap((directory) => [
            "--extension",
            directory,
        ]),
        ...(options.hostSocketPath === undefined
            ? []
            : ["--host-socket", options.hostSocketPath]),
    ];
    const child: ChildProcess = spawn(bin as string, args, {
        ...annexSpawnOptions(),
        env: { ...process.env, VERA_ANNEX_EXTENSION_CREDENTIAL: options.extensionCallCredential },
    });
    const pid = child.pid;
    if (pid === undefined || child.stdout === null || child.stderr === null) {
        throw new Error("The annex process did not start");
    }

    const url = await waitForAnnexUrl(child);
    const port = Number(new URL(url).port);
    const busyPort = wanted.port !== undefined && wanted.port !== port
        ? wanted.port
        : undefined;
    // A stand-in port is never saved, so the next start asks for the wanted one again.
    if (!wanted.saved && busyPort === undefined) {
        try {
            saveAnnexPort(options.home, port);
        } catch {
            // Unsaved, the next start chooses again.
        }
    }
    let closing = false;
    child.once("exit", (code, signal) => {
        if (closing) return;
        const reason = signal !== null
            ? `The annex exited on ${signal}.`
            : `The annex exited with code ${code ?? "unknown"}.`;
        options.onExit?.(reason);
    });

    return {
        url,
        pid,
        port,
        busyPort,
        async close() {
            closing = true;
            await stopAnnexChild(child);
        },
    };
}

export function waitForAnnexUrl(child: ChildProcess): Promise<string> {
    return new Promise((resolve, reject) => {
        let stdout = "";
        let stderr = "";
        let settled = false;
        const finish = (error: Error | undefined, url?: string): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            child.stdout?.off("data", onStdout);
            child.stderr?.off("data", onStderr);
            child.stdout?.resume();
            child.stderr?.resume();
            stdout = "";
            stderr = "";
            if (error !== undefined) {
                reject(error);
                return;
            }
            resolve(url as string);
        };
        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            const detail = stderr.trim();
            finish(new Error(
                detail.length > 0
                    ? `Annex did not listen in time: ${detail}`
                    : "Annex did not listen in time",
            ));
        }, LISTEN_DEADLINE_MS);

        const onStdout = (chunk: string): void => {
            if (stdout.length === 0) {
                const newline = chunk.indexOf("\n");
                const firstLine = newline < 0 ? chunk : chunk.slice(0, newline);
                chunk = firstLine.trimStart() + (newline < 0 ? "" : "\n");
            }
            stdout += chunk.slice(0, STARTUP_OUTPUT_LIMIT - stdout.length);
            const line = stdout.split("\n", 1)[0]?.trim() ?? "";
            if (line.startsWith("http://127.0.0.1:")) {
                finish(
                    undefined,
                    line.endsWith("/") ? line : `${line}/`,
                );
            }
        };
        const onStderr = (chunk: string): void => {
            stderr = (stderr + chunk.slice(-STARTUP_OUTPUT_LIMIT)).slice(-STARTUP_OUTPUT_LIMIT);
        };
        child.stdout?.setEncoding("utf8");
        child.stdout?.on("data", onStdout);
        child.stderr?.setEncoding("utf8");
        child.stderr?.on("data", onStderr);
        child.once("error", (error) => {
            finish(new Error(`Annex failed to start: ${error.message}`));
        });
        child.once("exit", (code, signal) => {
            const detail = stderr.trim();
            const status = signal !== null ? signal : `exit ${code ?? "unknown"}`;
            finish(new Error(
                detail.length > 0
                    ? `Annex exited before listening (${status}): ${detail}`
                    : `Annex exited before listening (${status})`,
            ));
        });
    });
}

async function stopAnnexChild(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) {
        return;
    }
    const exited = new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
    });
    child.kill("SIGTERM");
    const timedOut = await Promise.race([
        exited.then(() => false),
        new Promise<boolean>((resolve) => {
            setTimeout(() => resolve(true), STOP_GRACE_MS);
        }),
    ]);
    if (timedOut && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
    }
}
