import { windowsReleaseLaunch } from "../release/wrappers.ts";
import { releaseLaunchWarning } from "./release-launch-warning.ts";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { processStartedAt } from "./process-identity.ts";
import { backgroundWindowsSpawnOptions } from "../windows-background-spawn.ts";
import {
    childReleaseRoot,
    RELEASE_SUPERVISOR_NAME,
    releaseBinaryPath,
} from "../release/layout.ts";

export interface SupervisorHandleOptions {
    readonly pid: number;
    readonly startedAt?: string;
    readonly deadlineMs: number;
    readonly processGroup?: boolean;
    readonly command?: readonly string[];
    readonly home?: string;
    readonly onEvent?: (event: Record<string, unknown>) => void;
}

export interface SupervisorHandle {
    readonly pid: number | null;
    extendDeadline(deadlineMs: number): void;
    watchProcessGroup(pid: number, startedAt: string): void;
    forgetProcessGroup(pid: number): void;
    killNow(): void;
    detach(): void;
    readonly exited: Promise<void>;
}

export function residentSupervisorEntrypoint(): string {
    return fileURLToPath(new URL("./worker-supervisor.ts", import.meta.url));
}

export function residentSupervisorSpawnCommand(
    releaseRoot: string | undefined = childReleaseRoot(),
    platform: NodeJS.Platform = process.platform,
    warn?: (message: string) => void,
): readonly string[] {
    if (releaseRoot !== undefined) {
        if (platform === "win32") {
            const spec = windowsReleaseLaunch(releaseRoot, "supervisor", [], residentSupervisorEntrypoint(), { warn });
            return [spec.executable, ...spec.args];
        }
        const packed = releaseBinaryPath(RELEASE_SUPERVISOR_NAME, releaseRoot);
        if (existsSync(packed)) return [packed];
    }
    return [process.execPath, residentSupervisorEntrypoint()];
}

export function superviseWorker(
    options: SupervisorHandleOptions,
): SupervisorHandle {
    const command = options.command ?? residentSupervisorSpawnCommand(undefined, process.platform, releaseLaunchWarning(options.home));
    const [executable, ...args] = command;
    const child = spawn(executable as string, args, {
        argv0: "vera-supervisor",
        stdio: ["pipe", "pipe", "inherit"],
        ...backgroundWindowsSpawnOptions(),
    });

    const write = (message: Record<string, unknown>): void => {
        if (child.stdin.destroyed) {
            return;
        }
        child.stdin.write(`${JSON.stringify({ v: 1, ...message })}\n`);
    };

    readEvents(child.stdout, options.onEvent ?? ((event) => {
        if (event.type === "error" && typeof event.message === "string") {
            process.stderr.write(`${event.message}\n`);
        }
    }));

    const observedStart = options.startedAt === undefined ? processStartedAt(options.pid) : undefined;
    write({
        type: "watch",
        pid: options.pid,
        started_at: options.startedAt ?? (observedStart === undefined ? "" : new Date(observedStart).toISOString()),
        deadline_ms: options.deadlineMs,
        process_group: options.processGroup === true,
    });

    const exited = new Promise<void>((resolveExit) => {
        child.once("exit", () => resolveExit());
        child.once("error", () => resolveExit());
    });

    return {
        pid: child.pid ?? null,
        extendDeadline(deadlineMs: number): void {
            write({ type: "deadline", deadline_ms: deadlineMs });
        },
        watchProcessGroup(pid: number, startedAt: string): void {
            write({ type: "process_group", action: "watch", pid, started_at: startedAt });
        },
        forgetProcessGroup(pid: number): void {
            write({ type: "process_group", action: "forget", pid });
        },
        killNow(): void {
            write({ type: "kill" });
        },
        detach(): void {
            child.stdin.end();
        },
        exited,
    };
}

function readEvents(
    stream: NodeJS.ReadableStream,
    onEvent: (event: Record<string, unknown>) => void,
): void {
    let buffer = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
        buffer += chunk;
        let index = buffer.indexOf("\n");
        while (index !== -1) {
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (line !== "") {
                try {
                    onEvent(JSON.parse(line) as Record<string, unknown>);
                } catch {
                }
            }
            index = buffer.indexOf("\n");
        }
    });
}
