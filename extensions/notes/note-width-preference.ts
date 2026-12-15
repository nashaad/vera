import { constants, closeSync, fstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

export interface NoteWidthPreference {
    fullWidth: boolean;
}

const MAX_BYTES = 256;

export function parseNoteWidthPreference(value: unknown): NoteWidthPreference {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid note width preference");
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== 1 || keys[0] !== "fullWidth" || typeof record.fullWidth !== "boolean") {
        throw new Error("Invalid note width preference");
    }
    return { fullWidth: record.fullWidth };
}

// A missing file means the default, the narrow column.
export function readNoteWidthPreference(profilePath: string): NoteWidthPreference {
    let fd: number;
    try {
        fd = openSync(join(profilePath, "note-width-preference.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { fullWidth: false };
        throw error;
    }
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("Invalid note width preference file");
        const buffer = Buffer.alloc(MAX_BYTES + 1);
        const length = readSync(fd, buffer, 0, buffer.length, null);
        if (length > MAX_BYTES) throw new Error("Invalid note width preference file");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
        return parseNoteWidthPreference(JSON.parse(text));
    } finally {
        closeSync(fd);
    }
}

export function writeNoteWidthPreference(profilePath: string, preference: NoteWidthPreference): void {
    const content = JSON.stringify(parseNoteWidthPreference(preference));
    const path = join(profilePath, "note-width-preference.json");
    const temporary = join(profilePath, `.note-width-preference.${randomUUID()}.tmp`);
    let created = false;
    try {
        const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        created = true;
        try {
            writeFileSync(fd, content);
        } finally {
            closeSync(fd);
        }
        renameSync(temporary, path);
        created = false;
    } finally {
        if (created) unlinkSync(temporary);
    }
}
