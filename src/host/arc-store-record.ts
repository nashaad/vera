import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { veraArcStoreRecordPathIn } from "../profile-paths.ts";

export interface ArcStoreRecord {
    readonly recreatedAt: string | null;
}

export function readArcStoreRecord(home: string): ArcStoreRecord | null {
    let fd: number;
    try {
        fd = openSync(veraArcStoreRecordPathIn(home), "r");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
    }
    let text: string;
    try {
        const buffer = Buffer.alloc(1025);
        const length = readSync(fd, buffer, 0, buffer.length, 0);
        if (length > 1024) throw new Error("Arc store record is too large");
        text = buffer.subarray(0, length).toString("utf8");
    } finally {
        closeSync(fd);
    }
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || !("recreatedAt" in value)
        || (value.recreatedAt !== null && (typeof value.recreatedAt !== "string"
            || !Number.isFinite(Date.parse(value.recreatedAt))))) {
        throw new Error("Invalid Arc store record");
    }
    return { recreatedAt: value.recreatedAt as string | null };
}

export function writeArcStoreRecord(home: string, record: ArcStoreRecord): void {
    const path = veraArcStoreRecordPathIn(home);
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
        writeFileSync(temporary, JSON.stringify(record), { mode: 0o600, flag: "wx" });
        renameSync(temporary, path);
    } finally {
        rmSync(temporary, { force: true });
    }
}
