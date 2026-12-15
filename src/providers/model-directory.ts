import { readFileSync } from "node:fs";

import { SHIPPED_MODEL_DETAILS_PATH } from "../model/price-list.ts";
import { isSafeProviderId } from "./provider-id.ts";

export const DIRECTORY_PAGE_LIMIT = 20;
const MAX_NAME_LENGTH = 200;
const MAX_ENV_NAMES = 8;

export type DirectoryProtocol = "openai-chat" | "anthropic-messages";

export interface DirectoryEntry {
    readonly id: string;
    readonly name: string;
    readonly api: string;
    readonly protocol: DirectoryProtocol;
    readonly env: readonly string[];
}

export interface DirectoryMatch {
    readonly id: string;
    readonly name: string;
    readonly host: string;
    readonly api: string;
    readonly protocol: DirectoryProtocol;
    readonly env?: string;
}

export interface DirectorySearch {
    readonly matches: readonly DirectoryMatch[];
    /** Entries that match the query, or every entry when the query is empty. */
    readonly total: number;
}

/** The shipped file's top-level `directory` list, read by the host. */
export function projectProviderDirectory(body: unknown): readonly DirectoryEntry[] {
    const root = asRecord(body);
    if (root === undefined) return [];
    const entries: DirectoryEntry[] = [];
    for (const [id, raw] of Object.entries(root)) {
        const provider = asRecord(raw);
        if (provider === undefined || !isSafeProviderId(id)) continue;
        const protocol = protocolForPackage(provider.npm);
        if (protocol === undefined || typeof provider.api !== "string" || !isHttpUrl(provider.api)) continue;
        entries.push({
            id,
            name: cleanName(provider.name) ?? id,
            api: provider.api,
            protocol,
            env: envNames(provider.env),
        });
    }
    return entries;
}

export function parseStoredProviderDirectory(value: unknown): readonly DirectoryEntry[] {
    if (!Array.isArray(value)) return [];
    const entries: DirectoryEntry[] = [];
    for (const raw of value) {
        const entry = asRecord(raw);
        if (entry === undefined || typeof entry.id !== "string" || !isSafeProviderId(entry.id)) continue;
        if (typeof entry.api !== "string" || !isHttpUrl(entry.api)) continue;
        if (entry.protocol !== "openai-chat" && entry.protocol !== "anthropic-messages") continue;
        entries.push({
            id: entry.id,
            name: cleanName(entry.name) ?? entry.id,
            api: entry.api,
            protocol: entry.protocol,
            env: envNames(entry.env),
        });
    }
    return entries;
}

let shippedDirectory: { readonly path: string; readonly entries: readonly DirectoryEntry[] } | undefined;

export function shippedProviderDirectory(path = SHIPPED_MODEL_DETAILS_PATH): readonly DirectoryEntry[] {
    if (shippedDirectory?.path === path) return shippedDirectory.entries;
    let entries: readonly DirectoryEntry[] = [];
    try {
        const body = JSON.parse(readFileSync(path, "utf8")) as unknown;
        entries = parseStoredProviderDirectory(asRecord(body)?.directory);
    } catch {
        entries = [];
    }
    shippedDirectory = { path, entries };
    return entries;
}

/**
 * Searches the directory. `excluded` holds the ids Vera already ships or
 * has configured; they never appear in the result.
 */
export function searchProviderDirectory(
    entries: readonly DirectoryEntry[],
    query: string,
    excluded: ReadonlySet<string>,
): DirectorySearch {
    const available = entries.filter((entry) => !excluded.has(entry.id));
    const needle = query.trim().toLowerCase();
    if (needle.length === 0) return { matches: [], total: available.length };
    const found = available.filter((entry) =>
        entry.id.toLowerCase().includes(needle) || entry.name.toLowerCase().includes(needle));
    return {
        matches: found.slice(0, DIRECTORY_PAGE_LIMIT).map(toMatch),
        total: found.length,
    };
}

function toMatch(entry: DirectoryEntry): DirectoryMatch {
    const env = entry.env[0];
    return {
        id: entry.id,
        name: entry.name,
        host: new URL(entry.api).host,
        api: entry.api,
        protocol: entry.protocol,
        ...(env === undefined ? {} : { env }),
    };
}

function protocolForPackage(value: unknown): DirectoryProtocol | undefined {
    if (value === "@ai-sdk/openai-compatible") return "openai-chat";
    if (value === "@ai-sdk/anthropic") return "anthropic-messages";
    return undefined;
}

function isHttpUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return (url.protocol === "https:" || url.protocol === "http:") && url.username === "" && url.password === "";
    } catch {
        return false;
    }
}

function cleanName(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, MAX_NAME_LENGTH).trim();
    return cleaned.length === 0 ? undefined : cleaned;
}

function envNames(value: unknown): readonly string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((name): name is string => typeof name === "string" && /^[A-Z_][A-Z0-9_]*$/.test(name))
        .slice(0, MAX_ENV_NAMES);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}
