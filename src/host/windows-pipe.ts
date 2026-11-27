import { randomBytes, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createConnection } from "node:net";

import { veraRuntimeDirectoryIn } from "../profile-paths.ts";

export async function windowsPipeOccupied(path: string): Promise<boolean> {
    return await new Promise<boolean>((resolve) => {
        const socket = createConnection(path);
        const timer = setTimeout(() => finish(true), 250);
        const finish = (occupied: boolean): void => { clearTimeout(timer); socket.destroy(); resolve(occupied); };
        socket.once("connect", () => finish(true));
        socket.once("error", (error: NodeJS.ErrnoException) => finish(error.code !== "ECONNREFUSED" && error.code !== "ENOENT"));
    });
}

export function startupClaimPath(home: string): string {
    return join(veraRuntimeDirectoryIn(home), "host.sock.starting");
}

export function windowsPipeName(home: string, name: string, isProcessAlive: (pid: number) => boolean = processAlive): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error("Invalid Windows pipe name");
    return windowsPipeNameFromKey(readOrCreatePipeKey(home, isProcessAlive), name);
}

export function existingWindowsPipeName(home: string, name: string): string | undefined {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error("Invalid Windows pipe name");
    const key = readWindowsPipeKey(home);
    return key === undefined ? undefined : windowsPipeNameFromKey(key, name);
}

function windowsPipeNameFromKey(key: string, name: string): string {
    return `\\\\.\\pipe\\vera-${key}-${name}`;
}

function processAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
        if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
        throw error;
    }
}

export function readWindowsPipeKey(home: string): string | undefined {
    const path = join(veraRuntimeDirectoryIn(home), "pipe-key");
    let value: string;
    try {
        value = readFileSync(path, "utf8").trim();
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
    }
    if (!/^[a-f0-9]{64}$/.test(value)) throw new Error(`Invalid Windows pipe key: ${path}`);
    return value;
}

function readOrCreatePipeKey(home: string, isProcessAlive: (pid: number) => boolean): string {
    const runtime = veraRuntimeDirectoryIn(home);
    const path = join(runtime, "pipe-key");
    const existing = readWindowsPipeKey(home);
    if (existing !== undefined) return existing;
    const workers = join(runtime, "workers");
    let names: string[];
    try {
        names = readdirSync(workers).filter((name) => name.endsWith(".json"));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw new Error(`Windows pipe key is missing: ${path}; cannot read worker records: ${workers}`, { cause: error });
        }
        names = [];
    }
    for (const recordPath of [join(runtime, "host.json"), ...names.map((name) => join(workers, name))]) {
        let record: unknown;
        try {
            record = JSON.parse(readFileSync(recordPath, "utf8"));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
            throw new Error(`Windows pipe key is missing: ${path}; cannot read record: ${recordPath}`, { cause: error });
        }
        if (typeof record !== "object" || record === null || Array.isArray(record)) {
            throw new Error(`Windows pipe key is missing: ${path}; invalid record: ${recordPath}`);
        }
        const fields = record as Record<string, unknown>;
        const pids = [fields.pid, ...(fields.host_pid === undefined ? [] : [fields.host_pid])];
        for (const pid of pids) {
            if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) {
                throw new Error(`Windows pipe key is missing: ${path}; invalid PID in record: ${recordPath}`);
            }
            if (isProcessAlive(pid)) throw new Error(`Windows pipe key is missing: ${path}; PID ${pid} in ${recordPath} is still running`);
        }
    }
    mkdirSync(runtime, { recursive: true, mode: 0o700 });
    const temporary = join(runtime, `.pipe-key-${randomUUID()}.tmp`);
    writeFileSync(temporary, `${randomBytes(32).toString("hex")}\n`, { flag: "wx", mode: 0o600 });
    try {
        try {
            linkSync(temporary, path);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
        const key = readWindowsPipeKey(home);
        if (key === undefined) throw new Error(`Windows pipe key was removed: ${path}`);
        return key;
    } finally {
        unlinkSync(temporary);
    }
}
