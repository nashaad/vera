import { randomUUID } from "node:crypto";
import {
    chmodSync,
    closeSync,
    existsSync,
    fsyncSync,
    mkdirSync,
    openSync,
    renameSync,
    writeFileSync,
} from "node:fs";
import { chmod, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
    selectedVeraHome,
    veraRuntimeDirectoryIn,
} from "../profile-paths.ts";
import { readRegularFileText, readRegularFileTextSync } from "./regular-file.ts";

export const RESTART_RECORD_FORMAT_VERSION = 1;

export const MAX_RESTART_RECORDS = 500;

export type RestartCause = "stop" | "update" | "crash";

export const RESTART_CAUSES: readonly RestartCause[] = [
    "stop",
    "update",
    "crash",
];

export interface RestartRecord {
    readonly session_id: string;
    readonly cause: RestartCause;
    readonly target_build_id?: string;
    readonly at: string;
}

export function defaultRestartRecordPath(home?: string): string {
    return join(
        veraRuntimeDirectoryIn(selectedVeraHome(home)),
        "restarts",
        "restarts.jsonl",
    );
}

export function appendRestartRecord(
    record: RestartRecord,
    path: string = defaultRestartRecordPath(),
): void {
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    const file = openSync(path, "a", 0o600);
    try {
        writeFileSync(file, `${JSON.stringify({
            format_version: RESTART_RECORD_FORMAT_VERSION,
            ...record,
        })}\n`, "utf8");
        fsyncSync(file);
    } finally {
        closeSync(file);
    }
    trimToCap(path);
}

export function listRestartRecords(
    path: string = defaultRestartRecordPath(),
    since = -Infinity,
): readonly RestartRecord[] {
    const entries = readEntries(path);
    const { rows, lines, removed } = standing(entries, since);
    if (removed > 0) rewrite(path, lines);
    return rows;
}

// Returns how many records were removed. Lines this build cannot read are kept as they are.
export function clearRestartRecordsForSession(
    sessionId: string | null,
    path: string = defaultRestartRecordPath(),
): number {
    const entries = readEntries(path);
    const { lines, removed } = retire(entries, (record) => sessionId === null || record.session_id === sessionId);
    if (removed > 0) rewrite(path, lines);
    return removed;
}

export async function appendRestartRecordAsync(record: RestartRecord, path: string): Promise<void> {
    const directory = dirname(path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const file = await open(path, "a", 0o600);
    try {
        await file.writeFile(`${JSON.stringify({ format_version: RESTART_RECORD_FORMAT_VERSION, ...record })}\n`, "utf8");
        await file.sync();
    } finally {
        await file.close();
    }
    const entries = await readEntriesAsync(path);
    if (entries.length > MAX_RESTART_RECORDS) {
        await rewriteAsync(path, entries.slice(entries.length - MAX_RESTART_RECORDS).map((entry) => entry.raw));
    }
}

export async function listRestartRecordsAsync(path: string, since = -Infinity): Promise<readonly RestartRecord[]> {
    const { rows, lines, removed } = standing(await readEntriesAsync(path), since);
    if (removed > 0) await rewriteAsync(path, lines);
    return rows;
}

function standing(entries: LedgerEntry[], since: number) {
    const rows: RestartRecord[] = [];
    const retired = retire(entries, (record) => {
        if (Date.parse(record.at) < since) return true;
        rows.push(record);
        return false;
    });
    return { rows, ...retired };
}

export async function clearRestartRecordsForSessionAsync(sessionId: string | null, path: string): Promise<number> {
    const entries = await readEntriesAsync(path);
    const { lines, removed } = retire(entries, (record) => sessionId === null || record.session_id === sessionId);
    if (removed > 0) await rewriteAsync(path, lines);
    return removed;
}

function retire(entries: LedgerEntry[], matches: (record: RestartRecord) => boolean) {
    let removed = 0;
    const lines: string[] = [];
    for (const entry of entries) {
        if (entry.kind !== "record" || !matches(entry.record)) {
            lines.push(entry.raw);
            continue;
        }
        removed++;
        if (entry.record.cause === "crash") {
            lines.push(JSON.stringify({ format_version: 1, recovered_crash: entry.record.session_id, at: entry.record.at }));
        }
    }
    return { lines, removed };
}

function crashIds(entries: LedgerEntry[], since: number): Set<string> {
    const ids = new Set<string>();
    for (const entry of entries) {
        if (entry.kind === "marker" && Date.parse(entry.at) >= since) ids.add(entry.id);
        if (entry.kind === "record" && entry.record.cause === "crash" && Date.parse(entry.record.at) >= since) {
            ids.add(entry.record.session_id);
        }
    }
    return ids;
}

export function recordedCrashIds(path: string, since: number): Set<string> {
    return crashIds(readEntries(path), since);
}

export async function recordedCrashIdsAsync(path: string, since: number): Promise<Set<string>> {
    return crashIds(await readEntriesAsync(path), since);
}

type LedgerEntry =
    | { readonly kind: "marker"; readonly id: string; readonly at: string; readonly raw: string }
    | { readonly kind: "record"; readonly raw: string; readonly record: RestartRecord }
    | { readonly kind: "newer" | "malformed"; readonly raw: string };

function trimToCap(path: string): void {
    const entries = readEntries(path);
    if (entries.length <= MAX_RESTART_RECORDS) return;
    rewrite(
        path,
        entries.slice(entries.length - MAX_RESTART_RECORDS).map((entry) => entry.raw),
    );
}

function rewrite(path: string, lines: readonly string[]): void {
    const temporaryPath = join(dirname(path), `.restarts.${randomUUID()}.tmp`);
    const serialized = lines.length === 0 ? "" : `${lines.join("\n")}\n`;
    const file = openSync(temporaryPath, "wx", 0o600);
    try {
        writeFileSync(file, serialized, "utf8");
        fsyncSync(file);
    } finally {
        closeSync(file);
    }
    renameSync(temporaryPath, path);
}

async function rewriteAsync(path: string, lines: readonly string[]): Promise<void> {
    const temporaryPath = join(dirname(path), `.restarts.${randomUUID()}.tmp`);
    const serialized = lines.length === 0 ? "" : `${lines.join("\n")}\n`;
    try {
        const file = await open(temporaryPath, "wx", 0o600);
        try {
            await file.writeFile(serialized, "utf8");
            await file.sync();
        } finally {
            await file.close();
        }
        await rename(temporaryPath, path);
    } catch (error) {
        await unlink(temporaryPath).catch(() => {});
        throw error;
    }
}

function readEntries(path: string): LedgerEntry[] {
    if (!existsSync(path)) return [];
    let source: string;
    try {
        source = readRegularFileTextSync(path);
    } catch {
        return [];
    }
    return source
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map(parseEntry);
}

async function readEntriesAsync(path: string): Promise<LedgerEntry[]> {
    let source: string;
    try {
        source = await readRegularFileText(path);
    } catch {
        return [];
    }
    return source.split("\n").filter((line) => line.trim().length > 0).map(parseEntry);
}

function parseEntry(raw: string): LedgerEntry {
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return { kind: "malformed", raw };
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return { kind: "malformed", raw };
    }
    const version = (value as { format_version?: unknown }).format_version;
    if (typeof version === "number" && version > RESTART_RECORD_FORMAT_VERSION) {
        return { kind: "newer", raw };
    }
    if (version !== RESTART_RECORD_FORMAT_VERSION) {
        return { kind: "malformed", raw };
    }
    const fields = value as Record<string, unknown>;
    if (typeof fields.recovered_crash === "string" && fields.recovered_crash.length > 0
        && typeof fields.at === "string" && Number.isFinite(Date.parse(fields.at))) {
        return { kind: "marker", id: fields.recovered_crash, at: fields.at, raw };
    }
    const record = recordFrom(fields);
    return record === undefined
        ? { kind: "malformed", raw }
        : { kind: "record", raw, record };
}

function recordFrom(value: Record<string, unknown>): RestartRecord | undefined {
    const { session_id, cause, target_build_id, at } = value;
    if (typeof session_id !== "string" || session_id.length === 0) return undefined;
    if (!RESTART_CAUSES.includes(cause as RestartCause)) return undefined;
    if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return undefined;
    if (target_build_id !== undefined && typeof target_build_id !== "string") {
        return undefined;
    }
    return {
        session_id,
        cause: cause as RestartCause,
        at,
        ...(target_build_id === undefined ? {} : { target_build_id }),
    };
}
