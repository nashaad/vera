import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";

import type { AirlockConfig } from "../config/airlock.ts";
import { socketPlatformName, UNIX_SOCKET_PATH_LIMIT } from "../host/startup-failure.ts";
import { defaultVeraHomeDirectory, VERA_HOME_ENV, veraHomeDirectory } from "../profile-paths.ts";
import { veraSecretPaths } from "../secret-files.ts";
import { expectedHelperVersion } from "./helper-version.ts";
import { airlockInstanceName, airlockStateDirectory } from "./state-paths.ts";
import { AirlockPathMap, type AirlockLend } from "./paths.ts";
import type { AirlockToolContext } from "./tools.ts";
import { limactlEnv } from "./vm-exec.ts";

export { airlockInstanceName, airlockStateDirectory };

/** What `vera install airlock` records; see src/airlock/install.ts. */
export interface AirlockInstall {
    readonly binary: string;
    readonly guest_bin: string;
    readonly limactl: string;
    readonly version: string;
    /** The sources the binaries were built from; see helper-version.ts. */
    readonly helper_version?: string;
}

const NOT_INSTALLED = "Airlock is turned on in config but not installed. Run `vera install airlock`.";
const STALE_HELPER = "The installed Airlock helper does not match this version of Vera, so Airlock runs no tools. "
    + "Run `vera install airlock`.";
const STALE_VM = "this Airlock VM was started by a different Airlock helper. "
    + "Run `vera host stop`, close other Vera windows, then try again.";

const START_TIMEOUT_MS = 15 * 60 * 1000;
/** Matches LeaseRefresh in go/internal/airlock/lease.go. */
const LEASE_REFRESH_MS = 30 * 1000;

/** The variables that change which config git reads. */
function gitConfigEnv(): Record<string, string> {
    return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
        entry[1] !== undefined && (entry[0].startsWith("GIT_CONFIG") || entry[0] === "XDG_CONFIG_HOME")));
}

// Lima refuses an instance unless this, the longest socket under its home, fits a socket path.
const LIMA_SOCKET_TAIL = `/airlock/lima/${airlockInstanceName("")}/ssh.sock.1234567890123456`;

/** Why no VM can be made under this Vera home, or undefined when the path is short enough. */
export function airlockHomeProblem(home: string = veraHomeDirectory()): string | undefined {
    if (process.platform === "win32") return undefined;
    const limit = UNIX_SOCKET_PATH_LIMIT - 1 - Buffer.byteLength(LIMA_SOCKET_TAIL);
    // Lima resolves links, so the length that counts is the resolved one.
    const resolved = existsSync(home) ? realpathSync(home) : home;
    const length = Buffer.byteLength(resolved);
    if (length <= limit) return undefined;
    const usual = defaultVeraHomeDirectory();
    const shorter = usual !== home && Buffer.byteLength(usual) <= limit ? usual : "/tmp/vera";
    return `Vera's home path is too long for Airlock.\n`
        + `Home: ${resolved}\n`
        + `On ${socketPlatformName()} a home that uses Airlock can be at most ${limit} characters, and this one is ${length}.\n`
        + `Start Vera with a shorter home, for example: ${VERA_HOME_ENV}=${shorter} vera\n`
        + `Another home has its own settings: run \`${VERA_HOME_ENV}=${shorter} vera install airlock\` and turn Airlock on there.`;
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

/** Why the installed binaries may not run anything, or undefined when they may. */
export function airlockInstallProblem(install: AirlockInstall | undefined = readAirlockInstall()): string | undefined {
    if (install === undefined || !existsSync(install.binary)) return NOT_INSTALLED;
    const expected = expectedHelperVersion();
    if (expected === undefined || install.helper_version !== expected) return STALE_HELPER;
    return undefined;
}

/** What the process that runs a VM says about it. Matches Serving in go/internal/airlock/serving.go. */
interface Serving {
    readonly ready: boolean;
    readonly allowed_hosts: readonly string[];
    readonly helper_version?: string;
}

/** Why no command may run in a VM yet, or undefined when it may be used. */
export function vmProblem(
    servingPath: string,
    config: AirlockConfig,
    helperVersion: string | undefined = expectedHelperVersion(),
): string | undefined {
    let serving: Serving;
    try {
        serving = JSON.parse(readFileSync(servingPath, "utf8")) as Serving;
    } catch {
        return "the Airlock VM is not ready yet; try again in a moment";
    }
    if (serving.helper_version !== helperVersion) return STALE_VM;
    if (serving.ready !== true) return "the Airlock VM is restarting; try again in a moment";
    if (hostsKey(serving.allowed_hosts) !== hostsKey(config.allowed_hosts)) {
        return "another Vera process runs this Airlock VM with different allowed hosts. "
            + "Run a command there to update it, close it, or try again in a moment";
    }
    return undefined;
}

function hostsKey(hosts: readonly string[]): string {
    return hosts.join("\n");
}

/** One Lima instance per workspace; sessions in the same folder share it. */
interface ServeReply {
    readonly id?: number;
    readonly event?: string;
    readonly ok?: boolean;
    readonly error?: string;
    readonly lend?: AirlockLend;
    readonly lends?: readonly AirlockLend[];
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
    /** The list the proxy enforces; undefined when it is not known. */
    private allowedKey: string | undefined;
    private leaseTimer: ReturnType<typeof setInterval> | undefined;
    /** Another Vera process owns this VM's proxy; this one only runs tools. */
    private shared = false;
    readonly name: string;
    /** The config serve and exec read; written before serve starts. */
    readonly configPath: string;
    private readonly proxySocket: string;
    private readonly servingPath: string;
    /** Hosts the proxy refused, newest last, for the person to review. */
    readonly refused: Array<{ host: string; port: number; at: number }> = [];

    constructor(
        readonly workspace: string,
        private readonly install: AirlockInstall,
        private readonly stateDir: string,
    ) {
        this.name = airlockInstanceName(workspace);
        this.configPath = join(stateDir, `${this.name}.config.json`);
        this.proxySocket = join(stateDir, "run", `${this.name}.proxy.sock`);
        this.servingPath = join(stateDir, "run", `${this.name}.serving.json`);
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
        // A call that arrives while the VM starts waits for the same check.
        if (this.starting !== undefined) await this.starting;
        if (this.child !== undefined && this.child.exitCode === null) {
            await this.syncAllowed(config);
            this.assertUsable(config);
            return;
        }
        if (this.shared) {
            // Another Vera process serves this VM; use it while its proxy answers.
            if (await this.proxyAnswers()) {
                this.assertUsable(config);
                return;
            }
            this.shared = false;
        }
        this.starting ??= this.start(config).finally(() => { this.starting = undefined; });
        try {
            await this.starting;
        } catch (error) {
            this.dropLease();
            throw error;
        }
        this.assertUsable(config);
    }

    /**
     * Throws while the VM may not be used. Letting go of the lease lets a VM
     * whose owner has exited stop, so the next call can start it afresh.
     */
    private assertUsable(config: AirlockConfig): void {
        const problem = vmProblem(this.servingPath, config);
        if (problem === undefined) return;
        if (this.child === undefined) this.dropLease();
        throw new Error(problem);
    }

    private async proxyAnswers(): Promise<boolean> {
        try {
            const health = await fetch("http://airlock.health/", { unix: this.proxySocket, signal: AbortSignal.timeout(2000) } as RequestInit);
            return health.ok;
        } catch {
            return false;
        }
    }

    private async start(config: AirlockConfig): Promise<void> {
        const tooLong = airlockHomeProblem();
        if (tooLong !== undefined) throw new Error(tooLong);
        mkdirSync(join(this.stateDir, "run"), { recursive: true, mode: 0o700 });
        const configPath = this.configPath;
        writeFileSync(configPath, JSON.stringify({
            name: this.name,
            workspace: this.workspace,
            secret_paths: veraSecretPaths(),
            allowed_hosts: config.allowed_hosts,
            state_dir: this.stateDir,
            helper_version: expectedHelperVersion(),
            limactl: this.install.limactl,
            ...(config.cpus === undefined ? {} : { cpus: config.cpus }),
            ...(config.memory === undefined ? {} : { memory: config.memory }),
            ...(config.upstream_proxy === undefined ? {} : { upstream_proxy: config.upstream_proxy }),
            ...(config.ca_cert_files === undefined ? {} : {
                extra_ca_certs: config.ca_cert_files.map((file) => readFileSync(file, "utf8")),
            }),
        }, null, 2), { mode: 0o600 });
        this.allowedKey = hostsKey(config.allowed_hosts);
        const child = Bun.spawn(
            [this.install.binary, "serve", "--config", configPath, "--guest-bin", this.install.guest_bin],
            {
                stdin: "pipe",
                stdout: "pipe",
                stderr: "inherit",
                // limactl needs PATH and HOME; serve also asks git where hooks are.
                env: { ...limactlEnv(), ...gitConfigEnv() },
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
        const reader = child.stdout.getReader();
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffered += decoder.decode(value, { stream: true });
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
        const key = hostsKey(config.allowed_hosts);
        if (key === this.allowedKey) return;
        const reply = await this.send({ op: "allow", hosts: config.allowed_hosts });
        if (reply.ok !== true) {
            this.allowedKey = undefined; // the proxy now allows nothing
            throw new Error(`Airlock could not apply allowed_hosts: ${reply.error ?? "unknown error"}`);
        }
        this.allowedKey = key;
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
    // Checked on every use: an install can be replaced while this process runs.
    const install = readAirlockInstall();
    const problem = airlockInstallProblem(install);
    const existing = instances.get(workspace);
    if (problem !== undefined) {
        existing?.close();
        instances.delete(workspace);
        return problem;
    }
    if (existing !== undefined) return existing;
    const instance = new AirlockInstance(workspace, install!, airlockStateDirectory());
    instances.set(workspace, instance);
    return instance;
}

/** The tool context for a session in Airlock. Starting the VM is lazy. */
export function airlockToolContext(workspace: string, config: AirlockConfig): AirlockToolContext {
    const instance = airlockInstance(workspace);
    const install = readAirlockInstall();
    return {
        configPath: typeof instance === "string" ? "" : instance.configPath,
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
