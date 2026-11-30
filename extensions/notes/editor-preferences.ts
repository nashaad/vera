import { constants, closeSync, fstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { EXTENSION_PAGE_ID_PATTERN, isExtensionId } from "../../src/extensions/extension-id.ts";

export interface EditorIdentity {
    extensionId: string;
    pageId: string;
}

const MAX_BYTES = 4096;

export function parseEditorPreference(value: unknown): EditorIdentity | null {
    if (value === null) return null;
    if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid editor preference");
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== 2 || !keys.includes("extensionId") || !keys.includes("pageId")
        || typeof record.extensionId !== "string" || record.extensionId.length > MAX_BYTES
        || !isExtensionId(record.extensionId)
        || typeof record.pageId !== "string" || !EXTENSION_PAGE_ID_PATTERN.test(record.pageId)) {
        throw new Error("Invalid editor preference");
    }
    return { extensionId: record.extensionId, pageId: record.pageId };
}

export function readEditorPreference(profilePath: string): EditorIdentity | null {
    let fd: number;
    try {
        fd = openSync(join(profilePath, "editor-preference.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
    }
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error("Invalid editor preference file");
        const buffer = Buffer.alloc(MAX_BYTES + 1);
        let length = 0;
        while (length < buffer.length) {
            const count = readSync(fd, buffer, length, buffer.length - length, null);
            if (count === 0) break;
            length += count;
        }
        if (length > MAX_BYTES) throw new Error("Invalid editor preference file");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
        return parseEditorPreference(JSON.parse(text));
    } finally {
        closeSync(fd);
    }
}

export function writeEditorPreference(profilePath: string, choice: EditorIdentity | null): void {
    const validated = parseEditorPreference(choice);
    const content = JSON.stringify(validated);
    if (Buffer.byteLength(content) > MAX_BYTES) throw new Error("Editor preference is too large");
    const path = join(profilePath, "editor-preference.json");
    const temporary = join(profilePath, `.editor-preference.${randomUUID()}.tmp`);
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
