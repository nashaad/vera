import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

import { isCompiledRelease } from "../../src/release/runtime-path.ts";
import type { VeraExtensionRequestContext } from "../../src/sdk/extensions.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import { callNotesProcess, callerOf, isStaleEndpoint, signCaller, type NotesEndpoint } from "./process-wire.ts";

const READY_DEADLINE_MS = 30_000;
const STOP_GRACE_MS = 5_000;
const CRASH_WINDOW_MS = 60_000;
const CRASH_LIMIT = 5;
const STARTUP_OUTPUT_LIMIT = 4096;
const ENTRY = fileURLToPath(new URL("./process-server.ts", import.meta.url));

export interface NotesProcessOptions {
    readonly profile: string;
    readonly command?: readonly string[];
}

interface Running {
    readonly child: ChildProcess;
    readonly url: string;
    readonly secret: string;
    readonly exited: Promise<void>;
}

export function notesProcessCommand(profile: string): string[] {
    return [process.execPath, isCompiledRelease() ? "--vera-role=notes" : ENTRY, "--profile", profile];
}

export class NotesProcess {
    #starting: Promise<Running> | undefined;
    #current: Running | undefined;
    #closed = false;
    #exits: number[] = [];

    constructor(private readonly options: NotesProcessOptions) {}

    get pid(): number | undefined {
        return this.#current?.child.pid;
    }

    async endpoint(context: VeraExtensionRequestContext | undefined): Promise<NotesEndpoint> {
        return endpointFor(await this.#ensure(), context);
    }

    async request(name: string, payload: JsonValue | undefined, context: VeraExtensionRequestContext | undefined): Promise<JsonValue> {
        const signal = context?.signal ?? new AbortController().signal;
        const running = await this.#ensure();
        try {
            return await callNotesProcess(endpointFor(running, context), name, payload, signal);
        } catch (error) {
            if (!isStaleEndpoint(error)) throw error;
            this.#forget(running);
            return await callNotesProcess(endpointFor(await this.#ensure(), context), name, payload, signal);
        }
    }

    async dispose(): Promise<void> {
        this.#closed = true;
        const starting = this.#starting;
        this.#starting = undefined;
        this.#current = undefined;
        const running = await starting?.catch(() => undefined);
        if (running !== undefined) await stop(running);
    }

    #ensure(): Promise<Running> {
        if (this.#closed) return Promise.reject(new Error("Notes extension is closed"));
        if (this.#starting === undefined) {
            const now = Date.now();
            this.#exits = this.#exits.filter((at) => now - at < CRASH_WINDOW_MS);
            if (this.#exits.length >= CRASH_LIMIT) {
                return Promise.reject(new Error("The Notes process keeps exiting. See the host log."));
            }
            const starting = this.#start();
            this.#starting = starting;
            starting.then((running) => {
                if (this.#starting === starting) this.#current = running;
            }, () => {
                if (this.#starting === starting) this.#starting = undefined;
                this.#exits.push(Date.now());
            });
        }
        return this.#starting;
    }

    #forget(running: Running): void {
        if (this.#current !== running) return;
        this.#current = undefined;
        this.#starting = undefined;
        void stop(running);
    }

    async #start(): Promise<Running> {
        const [bin, ...args] = this.options.command ?? notesProcessCommand(this.options.profile);
        const secret = randomBytes(32).toString("hex");
        const child = spawn(bin!, args, { argv0: "vera-notes", stdio: ["pipe", "pipe", "inherit"] });
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
        child.once("exit", () => {
            if (this.#current?.child !== child) return;
            this.#current = undefined;
            this.#starting = undefined;
            if (!this.#closed) this.#exits.push(Date.now());
        });
        child.stdin?.on("error", () => {});
        child.stdin?.write(`${secret}\n`);
        const url = await waitForReady(child);
        if (this.#closed) {
            await stop({ child, url, secret, exited });
            throw new Error("Notes extension is closed");
        }
        child.stdout?.resume();
        return { child, url, secret, exited };
    }
}

function endpointFor(running: Running, context: VeraExtensionRequestContext | undefined): NotesEndpoint {
    return { url: running.url, token: signCaller(running.secret, callerOf(context)) };
}

function waitForReady(child: ChildProcess): Promise<string> {
    return new Promise((resolve, reject) => {
        let stdout = "";
        let settled = false;
        const finish = (error: Error | undefined, url?: string): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            child.stdout?.off("data", onData);
            if (error === undefined) resolve(url!);
            else reject(error);
        };
        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            finish(new Error("The Notes process did not start in time"));
        }, READY_DEADLINE_MS);
        const onData = (chunk: string): void => {
            stdout = (stdout + chunk).slice(0, STARTUP_OUTPUT_LIMIT);
            const newline = stdout.indexOf("\n");
            if (newline < 0) return;
            let ready: { url?: unknown; error?: unknown };
            try {
                ready = JSON.parse(stdout.slice(0, newline)) as typeof ready;
            } catch {
                child.kill("SIGKILL");
                finish(new Error("The Notes process sent an unreadable start line"));
                return;
            }
            if (typeof ready.url === "string" && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(ready.url)) {
                finish(undefined, ready.url);
                return;
            }
            child.kill("SIGKILL");
            finish(new Error(typeof ready.error === "string" ? `Notes could not open: ${ready.error}` : "The Notes process did not start"));
        };
        child.stdout?.setEncoding("utf8");
        child.stdout?.on("data", onData);
        child.once("error", (error) => finish(new Error(`The Notes process failed to start: ${error.message}`)));
        child.once("exit", (code, signal) => finish(new Error(`The Notes process exited before it was ready (${signal ?? `exit ${code ?? "unknown"}`})`)));
    });
}

async function stop(running: Running): Promise<void> {
    const { child } = running;
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.stdin?.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
    await running.exited;
    clearTimeout(timer);
}
