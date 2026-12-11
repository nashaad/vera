import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";

import type { AirlockConfig } from "../config/airlock.ts";
import { veraHomeDirectory } from "../profile-paths.ts";
import { GuestClient } from "./guest-client.ts";
import { AirlockPathMap, type AirlockLend } from "./paths.ts";
import type { AirlockToolContext } from "./tools.ts";

/** What `vera install airlock` records; see src/airlock/install.ts. */
export interface AirlockInstall {
    readonly binary: string;
    readonly guest_bin: string;
    readonly image: string;
    readonly limactl: string;
    readonly version: string;
}

const START_TIMEOUT_MS = 15 * 60 * 1000;
/** Matches LeaseRefresh in go/internal/airlock/lease.go. */
const LEASE_REFRESH_MS = 30 * 1000;

export function airlockStateDirectory(): string {
    return join(veraHomeDirectory(), "airlock");
}

export function airlockInstallPath(): string {
    return join(airlockStateDirectory(), "install.json");
}

export function readAirlockInstall(): AirlockInstall | undefined {
    try {
        return JSON.parse(readFileSync(airlockInstallPath(), "utf8")) as AirlockInstall;
    } catch {
        return undefined;
    }
}

/** One Lima instance per workspace; sessions in the same folder share it. */
export function airlockInstanceName(workspace: string): string {
    return `airlock-${createHash("sha256").update(workspace).digest("hex").slice(0, 10)}`;
}

interface ServeReply {
    readonly id?: number;
    readonly event?: string;
    readonly ok?: boolean;
    readonly error?: string;
    readonly lend?: AirlockLend;
    readonly lends?: readonly AirlockLend[];
    readonly exec_socket?: string;
    readonly proxy?: { readonly host: string; readonly port: number; readonly reason?: string };
}

/**
 * Owns this process's `vera-airlock serve` children, one per workspace. The
 * child boots the VM and runs the host egress proxy. Every Vera process that
 * uses the VM holds a lease (a file named after its pid, refreshed while it
 * runs). When the owner exits, serve keeps going while other leases live,
 * then stops the VM; inside the VM a watchdog powers off if serve vanishes.
 */
class AirlockInstance {
    private child: Subprocess<"pipe", "pipe", "inherit"> | undefined;
    private starting: Promise<void> | undefined;
    private nextId = 1;
    private readonly pending = new Map<number, (reply: ServeReply) => void>();
    private allowedKey = "";
    private leaseTimer: ReturnType<typeof setInterval> | undefined;
    /** Another Vera process owns this VM's proxy; this one only runs tools. */
    private shared = false;
    readonly name: string;
    readonly execSocket: string;
    readonly client: GuestClient;
    /** Hosts the proxy refused, newest last, for the person to review. */
    readonly refused: Array<{ host: string; port: number; at: number }> = [];

    constructor(
        readonly workspace: string,
        private readonly install: AirlockInstall,
        private readonly stateDir: string,
    ) {
        this.name = airlockInstanceName(workspace);
        this.execSocket = join(stateDir, "run", `${this.name}.exec.sock`);
        this.client = new GuestClient(this.execSocket);
    }

    lends(): readonly AirlockLend[] {
        try {
            return JSON.parse(readFileSync(join(this.stateDir, `${this.name}.lends.json`), "utf8")) as AirlockLend[];
        } catch {
            return [];
        }
    }

    private get leasePath(): string {
        return join(this.stateDir, "run", `${this.name}.leases`, String(process.pid));
    }

    /** Marks this process as a user of the VM, so it outlives our owner. */
    private holdLease(): void {
        const path = this.leasePath;
        const touch = (): void => {
            try {
                const now = new Date();
                utimesSync(path, now, now);
            } catch {
                mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
                writeFileSync(path, "", { mode: 0o600 });
            }
        };
        touch();
        if (this.leaseTimer === undefined) {
            this.leaseTimer = setInterval(touch, LEASE_REFRESH_MS);
            this.leaseTimer.unref?.();
        }
    }

    private dropLease(): void {
        if (this.leaseTimer !== undefined) clearInterval(this.leaseTimer);
        this.leaseTimer = undefined;
        try { rmSync(this.leasePath, { force: true }); } catch {}
    }

    async ready(config: AirlockConfig): Promise<void> {
        this.holdLease();
        if (this.child !== undefined && this.child.exitCode === null) {
            await this.syncAllowed(config);
            return;
        }
        if (this.shared) {
            // Another Vera process serves this VM; use it while it answers.
            try {
                await this.client.call({ op: "ping" }, AbortSignal.timeout(2000));
                return;
            } catch {
                this.shared = false;
            }
        }
        this.starting ??= this.start(config).finally(() => { this.starting = undefined; });
        await this.starting;
    }

    private async start(config: AirlockConfig): Promise<void> {
        mkdirSync(join(this.stateDir, "run"), { recursive: true, mode: 0o700 });
        const configPath = join(this.stateDir, `${this.name}.config.json`);
        writeFileSync(configPath, JSON.stringify({
            name: this.name,
            workspace: this.workspace,
            allowed_hosts: config.allowed_hosts,
            state_dir: this.stateDir,
            image: this.install.image,
            limactl: this.install.limactl,
            ...(config.cpus === undefined ? {} : { cpus: config.cpus }),
            ...(config.memory === undefined ? {} : { memory: config.memory }),
            ...(config.upstream_proxy === undefined ? {} : { upstream_proxy: config.upstream_proxy }),
            ...(config.ca_cert_files === undefined ? {} : {
                extra_ca_certs: config.ca_cert_files.map((file) => readFileSync(file, "utf8")),
            }),
        }, null, 2), { mode: 0o600 });
        this.allowedKey = config.allowed_hosts.join("\n");
        const child = Bun.spawn(
            [this.install.binary, "serve", "--config", configPath, "--guest-bin", this.install.guest_bin],
            {
                stdin: "pipe",
                stdout: "pipe",
                stderr: "inherit",
                // limactl needs PATH and HOME; nothing else from the host.
                env: pickEnv(["PATH", "HOME", "USER", "TMPDIR", "SYSTEMROOT", "USERPROFILE", "LOCALAPPDATA", "APPDATA",
                    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]),
            },
        );
        this.child = child;
        const ready = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("Airlock VM did not start in time")), START_TIMEOUT_MS);
            void this.readReplies(child, (reply) => {
                if (reply.event === "ready") {
                    clearTimeout(timer);
                    resolve();
                } else if (reply.event === "shared") {
                    clearTimeout(timer);
                    this.shared = true;
                    resolve();
                } else if (reply.event === "failed") {
                    clearTimeout(timer);
                    reject(new Error(`Airlock VM failed to start: ${reply.error ?? "unknown error"}`));
                }
            }).then(() => {
                clearTimeout(timer);
                reject(new Error("Airlock stopped before the VM was ready"));
            });
        });
        try {
            await ready;
        } catch (error) {
            child.kill();
            this.child = undefined;
            throw error;
        }
        if (this.shared) this.child = undefined;
    }

    private async readReplies(child: Subprocess<"pipe", "pipe", "inherit">, onEvent: (reply: ServeReply) => void): Promise<void> {
        const decoder = new TextDecoder();
        let buffered = "";
        for await (const chunk of child.stdout) {
            buffered += decoder.decode(chunk, { stream: true });
            let newline: number;
            while ((newline = buffered.indexOf("\n")) !== -1) {
                const line = buffered.slice(0, newline);
                buffered = buffered.slice(newline + 1);
                let reply: ServeReply;
                try {
                    reply = JSON.parse(line) as ServeReply;
                } catch {
                    continue;
                }
                if (reply.event === "proxy" && reply.proxy !== undefined) {
                    this.refused.push({ host: reply.proxy.host, port: reply.proxy.port, at: Date.now() });
                    if (this.refused.length > 200) this.refused.shift();
                } else if (reply.id !== undefined && this.pending.has(reply.id)) {
                    this.pending.get(reply.id)!(reply);
                    this.pending.delete(reply.id);
                } else {
                    onEvent(reply);
                }
            }
        }
        for (const resolve of this.pending.values()) resolve({ ok: false, error: "Airlock stopped" });
        this.pending.clear();
    }

    private send(command: Record<string, unknown>): Promise<ServeReply> {
        const child = this.child;
        if (child === undefined || child.exitCode !== null) {
            return Promise.resolve({
                ok: false,
                error: this.shared
                    ? "Another Vera process runs this Airlock VM; lend from there"
                    : "Airlock is not running in this Vera process",
            });
        }
        const id = this.nextId++;
        return new Promise((resolve) => {
            this.pending.set(id, resolve);
            child.stdin.write(`${JSON.stringify({ ...command, id })}\n`);
            void child.stdin.flush();
        });
    }

    private async syncAllowed(config: AirlockConfig): Promise<void> {
        const key = config.allowed_hosts.join("\n");
        if (key === this.allowedKey) return;
        const reply = await this.send({ op: "allow", hosts: config.allowed_hosts });
        if (reply.ok === true) this.allowedKey = key;
    }

    /** Lends a host folder; the VM restarts, ending running commands. */
    async lend(path: string, options: { writable?: boolean; timeoutMs?: number; private?: boolean } = {}): Promise<AirlockLend> {
        const reply = await this.send({
            op: "lend",
            path,
            writable: options.writable === true,
            private: options.private === true,
            ...(options.timeoutMs === undefined ? {} : { timeout_ms: options.timeoutMs }),
        });
        if (reply.ok !== true || reply.lend === undefined) throw new Error(reply.error ?? "Lend failed");
        return reply.lend;
    }

    async unlend(id: string): Promise<void> {
        const reply = await this.send({ op: "unlend", lend_id: id });
        if (reply.ok !== true) throw new Error(reply.error ?? "Unlend failed");
    }

    close(): void {
        this.dropLease();
        try { this.child?.stdin.end(); } catch {}
        this.child = undefined;
    }
}

function pickEnv(keys: readonly string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const key of keys) {
        const value = process.env[key];
        if (value !== undefined) out[key] = value;
    }
    return out;
}

const instances = new Map<string, AirlockInstance>();

/** The Airlock instance for a workspace, or the reason there is none. */
export function airlockInstance(workspace: string): AirlockInstance | string {
    const existing = instances.get(workspace);
    if (existing !== undefined) return existing;
    const install = readAirlockInstall();
    if (install === undefined || !existsSync(install.binary) || !existsSync(install.image)) {
        return "Airlock is turned on in config but not installed. Run `vera install airlock`.";
    }
    const instance = new AirlockInstance(workspace, install, airlockStateDirectory());
    instances.set(workspace, instance);
    return instance;
}

/** The tool context for a session in Airlock. Starting the VM is lazy. */
export function airlockToolContext(workspace: string, config: AirlockConfig): AirlockToolContext {
    const instance = airlockInstance(workspace);
    const install = readAirlockInstall();
    return {
        client: typeof instance === "string" ? new GuestClient("") : instance.client,
        execSocket: typeof instance === "string" ? "" : instance.execSocket,
        binary: install?.binary ?? "vera-airlock",
        async ready() {
            if (typeof instance === "string") throw new Error(instance);
            await instance.ready(config);
        },
        paths() {
            return new AirlockPathMap(workspace, typeof instance === "string" ? [] : instance.lends());
        },
        passEnv() {
            return pickEnv(config.pass_env);
        },
    };
}

export function closeAirlockInstances(): void {
    for (const instance of instances.values()) instance.close();
    instances.clear();
}

process.once("exit", closeAirlockInstances);
