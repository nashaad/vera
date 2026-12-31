// Keeps the values in a Vera home's machine/env, auth.json and MCP logins out of tool
// results, and keeps the file tools away from those files.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

import type { ToolPresentation } from "../model/types.ts";
import { ripgrepExclusion } from "./search-folders.ts";
import { defaultVeraHomeDirectory, extensionDataDirectoryIn, selectedVeraHome, veraMachineDirectoryIn, veraRuntimeDirectoryIn } from "../profile-paths.ts";

const MIN_SECRET_LENGTH = 8;
const MIN_FRAGMENT_LENGTH = 4;

const SECRET_NAME = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?|PAT|COOKIE|DSN)$|APIKEY$/i;
const AUTH_SECRET_FIELD = /token|secret|password|key|access|refresh|cookie/i;
const AUTH_PLAIN_FIELD = /(?:id|_at|At|expires\w*|Expires\w*|expiry|type|url|[eE]ndpoint)$/;

interface SecretSource {
    stamp: string | undefined;
}

// Values are only ever added: output produced before a rotation still holds the old one.
interface HomeSecrets {
    readonly names: Map<string, string>;
    readonly env: SecretSource;
    readonly auth: SecretSource;
    readonly mcpLogins: SecretSource;
    longestFirst: readonly (readonly [value: string, name: string])[];
}

const homes = new Map<string, HomeSecrets>();

export function redactSecrets(text: string): string {
    let redacted = text;
    for (const [value, name] of loadSecrets().longestFirst) {
        if (redacted.includes(value)) redacted = redacted.replaceAll(value, () => `[redacted ${name}]`);
    }
    return redacted;
}

// For text that stops short: also drops the first part of a secret left at its end.
export function redactCutEnd(text: string): string {
    const redacted = redactSecrets(text);
    const fragment = fragmentLength(redacted.length, (value, size) => redacted.endsWith(value.slice(0, size)));
    return redacted.slice(0, redacted.length - fragment);
}

// For text that starts late: also drops the last part of a secret left at its start.
export function redactCutStart(text: string): string {
    const redacted = redactSecrets(text);
    const fragment = fragmentLength(redacted.length, (value, size) => redacted.startsWith(value.slice(-size)));
    return redacted.slice(fragment);
}

function fragmentLength(textLength: number, isAtEdge: (value: string, size: number) => boolean): number {
    let longest = 0;
    for (const [value] of loadSecrets().longestFirst) {
        let size = Math.min(value.length - 1, textLength);
        while (size > longest && size >= MIN_FRAGMENT_LENGTH && !isAtEdge(value, size)) size -= 1;
        if (size >= MIN_FRAGMENT_LENGTH) longest = Math.max(longest, size);
    }
    return longest;
}

export function redactPresentation(presentation: ToolPresentation): ToolPresentation {
    return redactStrings(presentation) as ToolPresentation;
}

function redactStrings(value: unknown): unknown {
    if (typeof value === "string") return redactSecrets(value);
    if (Array.isArray(value)) return value.map(redactStrings);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactStrings(entry)]));
}

// Cheap when nothing changed: one stat for each file.
export function loadSecrets(): HomeSecrets {
    const home = selectedVeraHome();
    let secrets = homes.get(home);
    if (secrets === undefined) {
        secrets = { names: new Map(), env: { stamp: undefined }, auth: { stamp: undefined }, mcpLogins: { stamp: undefined }, longestFirst: [] };
        homes.set(home, secrets);
    }
    const before = secrets.names.size;
    const machine = veraMachineDirectoryIn(home);
    readIfChanged(join(machine, "env"), secrets.env, (text) => addEnvSecrets(text, secrets.names));
    readIfChanged(join(machine, "auth.json"), secrets.auth, (text) => addAuthSecrets(JSON.parse(text), secrets.names));
    readIfChanged(mcpLoginsPathIn(machine), secrets.mcpLogins, (text) => addAuthSecrets(JSON.parse(text), secrets.names));
    if (secrets.names.size !== before) {
        secrets.longestFirst = [...secrets.names].sort(([left], [right]) => right.length - left.length);
    }
    return secrets;
}

// Written by the vera.mcp extension.
function mcpLoginsPathIn(machine: string): string {
    return join(extensionDataDirectoryIn(machine, "vera.mcp"), "tokens.json");
}

// A file that is missing or half written is tried again on the next call.
function readIfChanged(path: string, source: SecretSource, take: (text: string) => void): void {
    try {
        const info = statSync(path);
        const stamp = `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
        if (stamp === source.stamp) return;
        take(readFileSync(path, "utf8"));
        source.stamp = stamp;
    } catch {
        return;
    }
}

function addSecret(names: Map<string, string>, value: string, name: string): void {
    if (value.length >= MIN_SECRET_LENGTH && !names.has(value)) names.set(value, name);
}

function addEnvSecrets(text: string, names: Map<string, string>): void {
    for (const line of text.split("\n")) {
        const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*?)\s*$/.exec(line);
        if (match === null) continue;
        const [, name, value] = match as unknown as [string, string, string];
        if (!SECRET_NAME.test(name)) continue;
        addSecret(names, value, name);
        addSecret(names, value.replace(/^(["'])(.*)\1$/, "$2"), name);
        // The host may still hold the value the file had when it started.
        addSecret(names, process.env[name] ?? "", name);
    }
}

// An oauth credential is itself a JSON document inside a string.
function addAuthSecrets(value: unknown, names: Map<string, string>, path: readonly string[] = []): void {
    if (typeof value === "object" && value !== null) {
        for (const [field, entry] of Object.entries(value)) addAuthSecrets(entry, names, [...path, field]);
        return;
    }
    if (typeof value !== "string") return;
    const nested = parseJsonObject(value);
    if (nested !== undefined) addAuthSecrets(nested, names, path);
    const field = path.at(-1) ?? "";
    const isLegacyToken = path.at(-2) === "tokens";
    if (!isLegacyToken && (!AUTH_SECRET_FIELD.test(field) || AUTH_PLAIN_FIELD.test(field))) return;
    const label = path.filter((part) => part !== "credentials" && part !== "tokens").join(".");
    addSecret(names, value, label);
}

function parseJsonObject(text: string): object | undefined {
    if (!text.startsWith("{")) return undefined;
    try {
        return JSON.parse(text) as object;
    } catch {
        return undefined;
    }
}

export interface SecretSearchGlobs {
    readonly globs: readonly string[];
    // Some globs are relative to the searched folder, so ripgrep must run in it.
    readonly anchored: boolean;
}

// Keeps a directory search out of the secret files of Vera homes, and no others.
export function secretSearchGlobs(searched: string): SecretSearchGlobs {
    const homes = [selectedVeraHome(), defaultVeraHomeDirectory()].map(resolvedPath);
    const parts = searched.split(sep);
    const enclosing = parts.findIndex((part) => part.toLowerCase().startsWith(".vera"));
    if (enclosing !== -1) homes.push(parts.slice(0, enclosing + 1).join(sep));

    const anchored: string[] = [];
    for (const home of new Set(homes)) {
        const machine = veraMachineDirectoryIn(home);
        if (isBelow(searched, join(machine, "env"))) {
            anchored.push(ripgrepExclusion(searched, join(machine, "env")));
        }
        if (isBelow(searched, join(machine, "auth.json"))) {
            anchored.push(`${ripgrepExclusion(searched, join(machine, "auth.json"))}*`);
        }
        if (isBelow(searched, mcpLoginsPathIn(machine))) {
            anchored.push(`${ripgrepExclusion(searched, mcpLoginsPathIn(machine))}*`);
        }
    }
    return {
        globs: ["!**/.vera*/machine/env", "!**/.vera*/machine/auth.json*", "!**/vera.mcp/tokens.json*", ...anchored],
        anchored: anchored.length > 0,
    };
}

function isBelow(folder: string, path: string): boolean {
    const prefix = folder.endsWith(sep) ? folder : `${folder}${sep}`;
    return path.toLowerCase().startsWith(prefix.toLowerCase());
}

// Returns the refusal for a file tool, or undefined to allow the path.
// `path` must already have its symlinks resolved.
export function secretFileRefusal(path: string, requestedPath: string): string | undefined {
    if (!isSecretFile(path)) return undefined;
    const reason = `Refused: ${requestedPath} holds a Vera home's secrets, which tools do not read or change.`;
    const name = basename(path).toLowerCase();
    if (name !== "env") {
        return name.startsWith("tokens.json")
            ? `${reason} The user signs in to an MCP server with /mcp-login.`
            : `${reason} Sign in with vera login to change credentials.`;
    }
    return `${reason} To add a line, append it with a shell command that prints nothing, `
        + `for example: printf 'NAME=%s\\n' "$NAME" >> '${path}'`;
}

function isSecretFile(path: string): boolean {
    const knownHomes = [selectedVeraHome(), defaultVeraHomeDirectory()];
    // By identity, so a secret file that is itself a link, or a hard link to one, is caught.
    const knownFiles = knownHomes.flatMap((home) =>
        [
            join(veraMachineDirectoryIn(home), "env"),
            join(veraMachineDirectoryIn(home), "auth.json"),
            mcpLoginsPathIn(veraMachineDirectoryIn(home)),
        ]);
    if (knownFiles.some((file) => sameFile(file, path))) return true;

    const name = basename(path).toLowerCase();
    if (name.startsWith("tokens.json") && basename(dirname(path)).toLowerCase() === "vera.mcp") return true;
    const isSecretName = name === "env" || name === "auth.json" || name.startsWith("auth.json.");
    if (!isSecretName || basename(dirname(path)).toLowerCase() !== "machine") return false;
    const home = dirname(dirname(path));
    return basename(home).toLowerCase().startsWith(".vera")
        || knownHomes.some((known) => resolvedPath(known).toLowerCase() === home.toLowerCase())
        || existsSync(veraRuntimeDirectoryIn(home))
        || existsSync(join(veraMachineDirectoryIn(home), "auth.json"));
}

function sameFile(left: string, right: string): boolean {
    try {
        const first = statSync(left);
        const second = statSync(right);
        return first.ino === second.ino && first.dev === second.dev;
    } catch {
        return false;
    }
}

function resolvedPath(path: string): string {
    try {
        return realpathSync(path);
    } catch {
        return resolve(path);
    }
}
