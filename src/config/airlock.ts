import { WHOLE_CONFIG } from "./airlock-guard.ts";
import { configProblem, expectedValue, isPlainObject } from "./diagnostic.ts";

/**
 * `airlock` in config.json: run every tool call inside the Airlock VM. Off
 * unless the person turns it on, and it needs `vera install airlock`.
 */
export interface AirlockConfig {
    readonly enabled: boolean;
    /** The only hosts the VM may reach, through the host egress proxy. */
    readonly allowed_hosts: readonly string[];
    /**
     * Names of host environment variables passed to commands in the VM. Only
     * these reach the VM; the rest of the host environment never does.
     */
    readonly pass_env: readonly string[];
    readonly cpus?: number;
    /** Lima memory size, such as "1GiB". */
    readonly memory?: string;
    /**
     * A proxy the host egress proxy sends allowed traffic through, for a
     * network that only lets traffic out that way.
     */
    readonly upstream_proxy?: string;
    /** PEM files the guest trusts too, for a network that re-signs TLS. */
    readonly ca_cert_files?: readonly string[];
}

const AIRLOCK_KEYS = new Set([
    "enabled", "allowed_hosts", "pass_env", "cpus", "memory", "upstream_proxy", "ca_cert_files",
]);
const HOST_RULE = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(?::([0-9]{1,5}))?$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_ENV = new Set([
    "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy",
    "ALL_PROXY", "all_proxy", "HOME", "USER", "PATH", "LD_PRELOAD", "LD_LIBRARY_PATH",
]);

/** Accepts what parseAllowRule in go/internal/airlock/proxy.go accepts. */
function isHostRule(entry: string): boolean {
    const match = HOST_RULE.exec(entry.toLowerCase());
    if (match === null) return false;
    const port = match[3];
    return port === undefined || (Number(port) >= 1 && Number(port) <= 65535);
}

export function parseAirlockConfig(value: unknown): AirlockConfig | undefined | null {
    if (value === undefined) return null;
    if (!isPlainObject(value)) {
        return configProblem("airlock", expectedValue("an object", value));
    }
    for (const key of Object.keys(value)) {
        if (!AIRLOCK_KEYS.has(key)) return configProblem(`airlock.${key}`, "unknown key");
    }
    const enabled = value.enabled ?? false;
    if (typeof enabled !== "boolean") {
        return configProblem("airlock.enabled", expectedValue("true or false", enabled));
    }
    const hosts = stringList(value.allowed_hosts, "airlock.allowed_hosts", (entry) =>
        isHostRule(entry), "a host like example.com or *.example.com, optionally with :port");
    if (hosts === undefined) return undefined;
    const passEnv = stringList(value.pass_env, "airlock.pass_env", (entry) =>
        ENV_NAME.test(entry) && !RESERVED_ENV.has(entry), "an environment variable name the VM does not set itself");
    if (passEnv === undefined) return undefined;
    const cpus = value.cpus;
    if (cpus !== undefined && (typeof cpus !== "number" || !Number.isInteger(cpus) || cpus < 1 || cpus > 64)) {
        return configProblem("airlock.cpus", expectedValue("a whole number from 1 to 64", cpus));
    }
    const memory = value.memory;
    if (memory !== undefined && (typeof memory !== "string" || !/^[0-9]+(\.[0-9]+)?[MG]iB$/.test(memory))) {
        return configProblem("airlock.memory", expectedValue("a size like 1GiB or 768MiB", memory));
    }
    const upstream = value.upstream_proxy;
    if (upstream !== undefined && (typeof upstream !== "string" || !/^https?:\/\/[^\s]+$/.test(upstream))) {
        return configProblem("airlock.upstream_proxy", expectedValue("an http:// proxy URL", upstream));
    }
    const caFiles = stringList(value.ca_cert_files, "airlock.ca_cert_files", (entry) => entry.length > 0, "a file path");
    if (caFiles === undefined) return undefined;
    return {
        enabled,
        allowed_hosts: hosts,
        pass_env: passEnv,
        ...(upstream === undefined ? {} : { upstream_proxy: upstream as string }),
        ...(caFiles.length === 0 ? {} : { ca_cert_files: caFiles }),
        ...(cpus === undefined ? {} : { cpus: cpus as number }),
        ...(memory === undefined ? {} : { memory: memory as string }),
    };
}

function stringList(
    value: unknown,
    field: string,
    valid: (entry: string) => boolean,
    rule: string,
): readonly string[] | undefined {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return configProblem(field, expectedValue("an array", value));
    const out: string[] = [];
    for (const [index, entry] of value.entries()) {
        if (typeof entry !== "string" || !valid(entry)) {
            return configProblem(`${field}[${index}]`, expectedValue(rule, entry));
        }
        out.push(entry);
    }
    return out;
}

/** Why no tool runs when the `airlock` entry could not be read. */
export function airlockUnreadableMessage(field: string): string {
    if (field === WHOLE_CONFIG) {
        return "No tools run: config.json could not be read and this Vera home uses Airlock, so Vera cannot tell "
            + "whether tools belong in the VM. Stop and ask the person to fix config.json.";
    }
    return `No tools run: the Airlock setting ${field} in config.json could not be read, so Vera cannot tell `
        + "whether tools belong in the VM. Stop and ask the person to fix it.";
}

/** Reads the Airlock settings back out of the tool options record. */
export function airlockConfigFromToolOptions(
    options: Readonly<Record<string, unknown>>,
): AirlockConfig | undefined {
    const value = options.airlock;
    if (!isPlainObject(value) || value.enabled !== true) return undefined;
    return value as unknown as AirlockConfig;
}
