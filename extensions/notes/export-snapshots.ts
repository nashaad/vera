import { NotesRefusal } from "./store/refusal.ts";
import { randomBytes } from "node:crypto";
import { MAX_IMAGE_PATH_BYTES, MAX_NOTE_BYTES, MAX_NOTE_LINKED_PATHS } from "./limits.ts";

const MAX_SNAPSHOTS = 16;
const SNAPSHOT_TTL_MS = 5 * 60_000;
const CHUNK_BYTES = 64 * 1024;

export interface ExportLink {
    readonly path: string;
    readonly id: string;
    readonly mime: string;
    readonly size: number;
}

interface Snapshot {
    readonly doc: string;
    readonly rev: number;
    readonly bytes: Buffer;
    readonly links: readonly ExportLink[];
    readonly timer: ReturnType<typeof setTimeout>;
}

export class ExportSnapshots {
    private readonly snapshots = new Map<string, Snapshot>();

    start(doc: string, rev: number, text: string, links: readonly ExportLink[]): { token: string; textSize: number } {
        if (this.snapshots.size >= MAX_SNAPSHOTS) throw new NotesRefusal("too many note exports", 413);
        const bytes = Buffer.from(text, "utf8");
        if (bytes.length > MAX_NOTE_BYTES) throw new NotesRefusal("invalid note text size", 413);
        if (links.length > MAX_NOTE_LINKED_PATHS || links.some((link) => Buffer.byteLength(link.path) > MAX_IMAGE_PATH_BYTES)) {
            throw new NotesRefusal("invalid note export links", 413);
        }
        const token = randomBytes(32).toString("hex");
        const timer = setTimeout(() => this.close(token), SNAPSHOT_TTL_MS);
        timer.unref();
        this.snapshots.set(token, { doc, rev, bytes, links, timer });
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

    links(token: string, doc: string, rev: number, after: string): { items: readonly ExportLink[]; next?: string } {
        const links = this.get(token, doc, rev).links;
        const index = after === "" ? 0 : links.findIndex((link) => link.path === after) + 1;
        if (after !== "" && index === 0) throw new NotesRefusal("invalid export cursor", 400);
        const items = links.slice(index, index + 100);
        return { items, ...(index + items.length < links.length ? { next: items[items.length - 1]!.path } : {}) };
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
