import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { SandboxViolationEvent } from "@anthropic-ai/sandbox-runtime";

import { encodedAttribution } from "./attribution.ts";

const LOG_PATH = "/usr/bin/log";
const SANDBOX_MARKER = "Sandbox:";
// The same three services srt's own monitor drops as noise.
const NOISY_FRAGMENTS = [
    "mDNSResponder",
    "mach-lookup com.apple.diagnosticd",
    "mach-lookup com.apple.analyticsd",
];

export interface SandboxLogMonitor {
    /** True once `log` is reading events; false if it could not start or ended first. */
    readonly attached: Promise<boolean>;
    stop(): void;
}

export interface SandboxLogMonitorOptions {
    readonly guardPath: string;
    readonly suffix: string;
    readonly onDenial: (denial: SandboxViolationEvent) => void;
}

// The guard is detached so a SIGKILL to this process's group misses it. It then
// sees its stdin close and ends `log`; a signal to the guard would orphan `log`.
export function startSandboxLogMonitor(
    options: SandboxLogMonitorOptions,
): SandboxLogMonitor {
    const child = spawn(
        options.guardPath,
        [
            "--",
            LOG_PATH,
            "stream",
            "--predicate",
            `(eventMessage ENDSWITH "_${options.suffix}_SBX")`,
            "--style",
            "ndjson",
        ],
        { stdio: ["pipe", "pipe", "ignore"], detached: true },
    );
    let settleAttached: (value: boolean) => void = () => undefined;
    const attached = new Promise<boolean>((resolve) => {
        settleAttached = resolve;
    });
    let stopped = false;
    child.on("error", () => settleAttached(false));
    child.on("close", () => settleAttached(false));
    // A write after the guard has exited fails here; the exit is reported on the child.
    child.stdin?.on("error", () => undefined);
    const lines = createInterface({ input: child.stdout! });
    let isFirstLine = true;
    lines.on("line", (line) => {
        if (isFirstLine) {
            isFirstLine = false;
            settleAttached(true);
            return;
        }
        const denial = denialFromLogLine(line);
        if (denial !== undefined) options.onDenial(denial);
    });
    return {
        attached,
        stop(): void {
            if (stopped) return;
            stopped = true;
            child.stdin?.end();
            // The guard takes up to a second to end `log`; do not hold the process open for it.
            child.stdout?.destroy();
            child.unref();
        },
    };
}

function denialFromLogLine(line: string): SandboxViolationEvent | undefined {
    const message = eventMessageOf(line);
    return message === undefined ? undefined : denialFromMessage(message);
}

export function denialFromMessage(message: string): SandboxViolationEvent | undefined {
    const text = sandboxText(message);
    if (text === undefined) return undefined;
    if (NOISY_FRAGMENTS.some((fragment) => text.includes(fragment))) return undefined;
    return {
        line: text,
        encodedCommand: encodedAttribution(message),
        timestamp: new Date(),
    };
}

function sandboxText(message: string): string | undefined {
    const denyLine = message
        .split("\n")
        .find((line) => line.includes(SANDBOX_MARKER) && line.includes("deny"));
    if (denyLine === undefined) return undefined;
    const start = denyLine.indexOf(SANDBOX_MARKER) + SANDBOX_MARKER.length;
    const text = denyLine.slice(start).trim();
    return text.length > 0 ? text : undefined;
}

function eventMessageOf(line: string): string | undefined {
    let event: unknown;
    try {
        event = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (typeof event !== "object" || event === null) return undefined;
    const message = (event as { readonly eventMessage?: unknown }).eventMessage;
    return typeof message === "string" ? message : undefined;
}
