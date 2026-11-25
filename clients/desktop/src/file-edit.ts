import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, rename, stat, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import {
    MAX_FILE_EDIT_BYTES,
    MAX_FILE_EDIT_LINES,
    type FileEditDisk,
    type FileEditLineEnding,
    type FileEditRead,
    type FileEditSave,
} from "../../ui/src/protocol/bridge.ts";

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
// O_NONBLOCK keeps a FIFO swapped in after the first check from hanging the read, and
// O_NOFOLLOW refuses a link swapped in place of the file.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
const MODE_BITS = 0o777;
const REVISION = /^[0-9a-f]{64}$/;

type Editable = {
    readonly text: string;
    readonly lines: number;
    readonly bom: boolean;
    readonly eol: FileEditLineEnding;
};

type Resolved =
    | { readonly ok: true; readonly realPath: string }
    | { readonly ok: false; readonly reason: string };

type Opened =
    | { readonly ok: true; readonly bytes: Buffer; readonly dev: number; readonly ino: number; readonly mode: number }
    | { readonly ok: false; readonly reason: string };

type Staged = { readonly tempPath: string; readonly dev: number; readonly ino: number };

const queues = new Map<string, Promise<unknown>>();

// Saves to one canonical file run in order, so two spellings of the same path cannot race.
function serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
    const prior = queues.get(key) ?? Promise.resolve();
    const next = prior.catch(() => undefined).then(run);
    queues.set(key, next);
    const clear = (): void => {
        if (queues.get(key) === next) queues.delete(key);
    };
    void next.then(clear, clear);
    return next;
}

function reasonOf(error: unknown): string | undefined {
    if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
    return typeof error.code === "string" ? error.code : undefined;
}

function inside(root: string, target: string): boolean {
    const rel = relative(root, target);
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// The revision names the file (device and inode) as well as its bytes, so a file
// replaced with identical content still makes an open draft stale.
function revisionOf(dev: number, ino: number, bytes: Buffer): string {
    return createHash("sha256").update(`${dev}:${ino}\u0000`).update(bytes).digest("hex");
}

async function resolveTarget(workspace: string, candidate: string): Promise<Resolved> {
    let root: string;
    try {
        root = await realpath(workspace);
        if (!(await stat(root)).isDirectory()) throw new Error("not a directory");
    } catch {
        return { ok: false, reason: "Vera cannot open this session's workspace." };
    }
    let target: string;
    try {
        target = await realpath(candidate);
    } catch (error) {
        const code = reasonOf(error);
        return { ok: false, reason: code === "ENOENT" || code === "ENOTDIR" ? "This file is gone." : "This file could not be read." };
    }
    if (!inside(root, target)) return { ok: false, reason: "This file is outside this session's workspace." };
    let entry;
    try {
        entry = await lstat(candidate);
    } catch (error) {
        return { ok: false, reason: reasonOf(error) === "ENOENT" ? "This file is gone." : "This file could not be read." };
    }
    if (entry.isSymbolicLink()) return { ok: false, reason: "This is a link, so it cannot be edited here." };
    let info;
    try {
        info = await stat(target);
    } catch (error) {
        return { ok: false, reason: reasonOf(error) === "ENOENT" ? "This file is gone." : "This file could not be read." };
    }
    if (info.isDirectory()) return { ok: false, reason: "This is a folder." };
    if (!info.isFile()) return { ok: false, reason: "This is not a regular file." };
    if (info.nlink > 1) return { ok: false, reason: "This file has more than one link, so it cannot be edited here." };
    return { ok: true, realPath: target };
}

// The check on the opened handle is the one that counts: a swap between resolveTarget
// and open must show up as a non-regular file here rather than as a blocking read.
async function readOpened(realPath: string): Promise<Opened> {
    let handle: FileHandle;
    try {
        handle = await open(realPath, READ_FLAGS);
    } catch (error) {
        const code = reasonOf(error);
        const reason = code === "ENOENT" || code === "ENOTDIR"
            ? "This file is gone."
            : code === "ELOOP"
                ? "This is a link, so it cannot be edited here."
                : "This file could not be read.";
        return { ok: false, reason };
    }
    try {
        const info = await handle.stat();
        if (info.isDirectory()) return { ok: false, reason: "This is a folder." };
        if (!info.isFile()) return { ok: false, reason: "This is not a regular file." };
        if (info.nlink > 1) return { ok: false, reason: "This file has more than one link, so it cannot be edited here." };
        if (info.size > MAX_FILE_EDIT_BYTES) return { ok: false, reason: "This file is too large to edit." };
        const buffer = Buffer.alloc(MAX_FILE_EDIT_BYTES + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
            if (bytesRead === 0) break;
            offset += bytesRead;
        }
        if (offset > MAX_FILE_EDIT_BYTES) return { ok: false, reason: "This file is too large to edit." };
        return {
            ok: true,
            bytes: buffer.subarray(0, offset),
            dev: info.dev,
            ino: info.ino,
            mode: info.mode & MODE_BITS,
        };
    } catch {
        return { ok: false, reason: "This file could not be read." };
    } finally {
        await handle.close().catch(() => undefined);
    }
}

function countLines(text: string): number {
    if (text.length === 0) return 0;
    let lines = 1;
    for (let index = 0; index < text.length; index++) {
        if (text.charCodeAt(index) !== 10) continue;
        lines++;
        if (lines > MAX_FILE_EDIT_LINES) return lines;
    }
    return lines;
}

function decodeEditable(bytes: Buffer): { readonly ok: true; readonly value: Editable } | { readonly ok: false; readonly reason: string } {
    const bom = bytes.length >= 3 && bytes.subarray(0, 3).equals(UTF8_BOM);
    const body = bom ? bytes.subarray(3) : bytes;
    let raw: string;
    try {
        raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
    } catch {
        return { ok: false, reason: "This file is not UTF-8 text." };
    }
    if (raw.includes("\u0000")) return { ok: false, reason: "This file is not text." };
    let crlf = 0;
    let lf = 0;
    let cr = 0;
    for (let index = 0; index < raw.length; index++) {
        const code = raw.charCodeAt(index);
        if (code === 13) {
            if (raw.charCodeAt(index + 1) === 10) {
                crlf++;
                index++;
            } else {
                cr++;
            }
        } else if (code === 10) {
            lf++;
        }
    }
    if ([crlf, lf, cr].filter((count) => count > 0).length > 1) {
        return { ok: false, reason: "This file mixes line endings, so it cannot be edited here." };
    }
    const eol: FileEditLineEnding = crlf > 0 ? "\r\n" : cr > 0 ? "\r" : "\n";
    const text = eol === "\n" ? raw : raw.replace(eol === "\r\n" ? /\r\n/g : /\r/g, "\n");
    const lines = countLines(text);
    if (lines > MAX_FILE_EDIT_LINES) {
        return { ok: false, reason: `This file has more than ${MAX_FILE_EDIT_LINES.toLocaleString("en-US")} lines, so it opens read-only.` };
    }
    return { ok: true, value: { text, lines, bom, eol } };
}

function encode(text: string, eol: FileEditLineEnding, bom: boolean): Buffer {
    const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const body = eol === "\n" ? normalized : normalized.replace(/\n/g, eol);
    const bytes = Buffer.from(body, "utf8");
    return bom ? Buffer.concat([UTF8_BOM, bytes]) : bytes;
}

function failure(reason: string): FileEditSave {
    return reason === "This file is gone."
        ? { ok: false, kind: "conflict", reason: "This file is gone. Your draft is still here." }
        : { ok: false, kind: "error", reason };
}

function changed(): FileEditSave {
    return { ok: false, kind: "conflict", reason: "This file changed on disk." };
}

function conflict(bytes: Buffer, revision: string): FileEditSave {
    const disk = decodeEditable(bytes);
    return {
        ok: false,
        kind: "conflict",
        reason: "This file changed on disk.",
        ...(disk.ok ? { disk: { text: disk.value.text, revision } satisfies FileEditDisk } : {}),
    };
}

// After staging, any change to the target is a conflict, so the draft is kept.
function changedAfterStage(reason: string): FileEditSave {
    return reason === "This file is gone."
        ? { ok: false, kind: "conflict", reason: "This file is gone. Your draft is still here." }
        : changed();
}

// The temp file is created with mode 0600 and then set to the target's mode on the
// descriptor, because open applies the process umask to the mode it is given.
async function stageTemp(realPath: string, bytes: Buffer, mode: number): Promise<Staged> {
    const tempPath = join(dirname(realPath), `.${basename(realPath)}.vera-save-${randomBytes(6).toString("hex")}`);
    let handle: FileHandle | undefined;
    let created = false;
    try {
        handle = await open(tempPath, "wx", 0o600);
        created = true;
        await handle.chmod(mode === 0 ? 0o600 : mode);
        await handle.writeFile(bytes);
        await handle.sync();
        const info = await handle.stat();
        await handle.close();
        handle = undefined;
        return { tempPath, dev: info.dev, ino: info.ino };
    } catch (error) {
        await handle?.close().catch(() => undefined);
        // Only a file this call created may be removed here.
        if (created) await unlink(tempPath).catch(() => undefined);
        throw error;
    }
}

async function syncFolder(realPath: string): Promise<void> {
    try {
        const handle = await open(dirname(realPath), "r");
        try {
            await handle.sync();
        } finally {
            await handle.close();
        }
    } catch {
        // The rename is already durable on the file; a folder sync is best effort on some systems.
    }
}

async function saveLocked(
    workspace: string,
    candidate: string,
    expectedPath: string,
    revision: string,
    draft: string,
): Promise<FileEditSave> {
    const resolved = await resolveTarget(workspace, candidate);
    if (!resolved.ok) return failure(resolved.reason);
    if (resolved.realPath !== expectedPath) return changed();
    const current = await readOpened(resolved.realPath);
    if (!current.ok) return failure(current.reason);
    const currentRevision = revisionOf(current.dev, current.ino, current.bytes);
    if (currentRevision !== revision) return conflict(current.bytes, currentRevision);
    const decoded = decodeEditable(current.bytes);
    if (!decoded.ok) return { ok: false, kind: "error", reason: decoded.reason };
    const normalized = draft.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const lines = countLines(normalized);
    if (lines > MAX_FILE_EDIT_LINES) {
        return { ok: false, kind: "error", reason: `This file has more than ${MAX_FILE_EDIT_LINES.toLocaleString("en-US")} lines.` };
    }
    const encoded = encode(normalized, decoded.value.eol, decoded.value.bom);
    if (encoded.length > MAX_FILE_EDIT_BYTES) return { ok: false, kind: "error", reason: "This file is too large to edit." };
    // An unchanged draft keeps the file's exact bytes and metadata: no temp file, no rename.
    if (encoded.equals(current.bytes)) {
        return { ok: true, revision: currentRevision, size: current.bytes.length, lines };
    }
    let staged: Staged | undefined;
    try {
        staged = await stageTemp(expectedPath, encoded, current.mode);
    } catch {
        return { ok: false, kind: "error", reason: "This file could not be saved." };
    }
    try {
        // The target can move or change while the temp file is staged. Every check
        // repeats here, immediately before the rename. This is still not a
        // cross-process compare-and-swap: a writer that lands between this check
        // and rename is lost, which is the documented residual race.
        const latest = await resolveTarget(workspace, candidate);
        if (!latest.ok) return changedAfterStage(latest.reason);
        if (latest.realPath !== expectedPath) return changed();
        const again = await readOpened(expectedPath);
        if (!again.ok) return changedAfterStage(again.reason);
        const againRevision = revisionOf(again.dev, again.ino, again.bytes);
        if (againRevision !== revision) return conflict(again.bytes, againRevision);
        const saved = revisionOf(staged.dev, staged.ino, encoded);
        const size = encoded.length;
        try {
            await rename(staged.tempPath, expectedPath);
        } catch {
            return { ok: false, kind: "error", reason: "This file could not be saved." };
        }
        staged = undefined;
        await syncFolder(expectedPath);
        return { ok: true, revision: saved, size, lines };
    } finally {
        if (staged !== undefined) await unlink(staged.tempPath).catch(() => undefined);
    }
}

export async function readEditableFile(workspace: string, candidate: string): Promise<FileEditRead> {
    if (!isAbsolute(candidate)) return { ok: false, reason: "This file is outside this session's workspace." };
    const resolved = await resolveTarget(workspace, candidate);
    if (!resolved.ok) return resolved;
    const read = await readOpened(resolved.realPath);
    if (!read.ok) return read;
    const decoded = decodeEditable(read.bytes);
    if (!decoded.ok) return decoded;
    return {
        ok: true,
        text: decoded.value.text,
        revision: revisionOf(read.dev, read.ino, read.bytes),
        size: read.bytes.length,
        lines: decoded.value.lines,
        bom: decoded.value.bom,
        eol: decoded.value.eol,
    };
}

export async function saveEditableFile(workspace: string, candidate: string, revision: string, draft: string): Promise<FileEditSave> {
    if (!isAbsolute(candidate)) return { ok: false, kind: "error", reason: "This file is outside this session's workspace." };
    if (typeof draft !== "string") return { ok: false, kind: "error", reason: "This draft is not text." };
    if (typeof revision !== "string" || !REVISION.test(revision)) {
        return { ok: false, kind: "error", reason: "This draft is out of date. Reopen the file and try again." };
    }
    if (draft.length > MAX_FILE_EDIT_BYTES) return { ok: false, kind: "error", reason: "This file is too large to edit." };
    const resolved = await resolveTarget(workspace, candidate);
    if (!resolved.ok) return failure(resolved.reason);
    const expectedPath = resolved.realPath;
    return serialized(expectedPath, () => saveLocked(workspace, candidate, expectedPath, revision, draft));
}
