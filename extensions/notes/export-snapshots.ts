import { NotesRefusal } from "./store/refusal.ts";
import { randomBytes } from "node:crypto";
import { MAX_NOTE_BYTES } from "./limits.ts";

const MAX_SNAPSHOTS = 16;
const SNAPSHOT_TTL_MS = 5 * 60_000;
const CHUNK_BYTES = 64 * 1024;

interface Snapshot {
    readonly doc: string;
    readonly rev: number;
    readonly bytes: Buffer;
    readonly timer: ReturnType<typeof setTimeout>;
}

export class ExportSnapshots {
    private readonly snapshots = new Map<string, Snapshot>();

    start(doc: string, rev: number, text: string): { token: string; textSize: number } {
        if (this.snapshots.size >= MAX_SNAPSHOTS) throw new NotesRefusal("too many note exports", 413);
        const bytes = Buffer.from(text, "utf8");
        if (bytes.length > MAX_NOTE_BYTES) throw new NotesRefusal("invalid note text size", 413);
        const token = randomBytes(32).toString("hex");
        const timer = setTimeout(() => this.close(token), SNAPSHOT_TTL_MS);
        timer.unref();
        this.snapshots.set(token, { doc, rev, bytes, timer });
        return { token, textSize: bytes.length };
    }

    chunk(token: string, doc: string, rev: number, offset: number): { data: string; next: number | null } {
        const bytes = this.get(token, doc, rev).bytes;
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length
            || (offset < bytes.length && (bytes[offset]! & 0xc0) === 0x80)) throw new NotesRefusal("invalid offset", 400);
        let end = Math.min(offset + CHUNK_BYTES, bytes.length);
        while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
        return { data: bytes.subarray(offset, end).toString("base64"), next: end === bytes.length ? null : end };
    }

    private get(token: string, doc: string, rev: number): Snapshot {
        const snapshot = this.snapshots.get(token);
        if (snapshot === undefined) throw new NotesRefusal("invalid note export", 404);
        if (snapshot.doc !== doc || snapshot.rev !== rev) throw new NotesRefusal("invalid note export", 409);
        return snapshot;
    }

    close(token: string): void {
        const snapshot = this.snapshots.get(token);
        if (snapshot === undefined) return;
        clearTimeout(snapshot.timer);
        this.snapshots.delete(token);
    }

    dispose(): void {
        for (const token of this.snapshots.keys()) this.close(token);
    }
}
