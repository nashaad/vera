import { NotesRefusal } from "./store/refusal.ts";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_RESULTS = 16;
const TTL = 5 * 60 * 1000;

export class ImageResults {
    private readonly root: string;
    private readonly directory: string;
    private readonly entries = new Map<string, { bytes: number; timer: ReturnType<typeof setTimeout> }>();

    constructor(profile: string, private readonly write: (fd: number, json: string) => void = (fd, json) => writeFileSync(fd, json)) {
        this.root = join(profile, "image-results");
        this.directory = join(this.root, `${process.pid}-${randomBytes(16).toString("hex")}`);
    }

    pack(value: unknown): unknown {
        const json = JSON.stringify(value);
        const bytes = Buffer.byteLength(json);
        if (bytes < 900000) return value;
        if (bytes > MAX_BYTES || this.entries.size >= MAX_RESULTS) throw new NotesRefusal("image upload result limit exceeded", 413);
        mkdirSync(this.directory, { recursive: true, mode: 0o700 });
        const token = randomBytes(32).toString("hex");
        const path = join(this.directory, token);
        const fd = openSync(path, "wx", 0o600);
        try {
            this.write(fd, json);
        } catch (error) {
            try { rmSync(path, { force: true }); } catch {}
            throw error;
        } finally {
            closeSync(fd);
        }
        const timer = setTimeout(() => this.remove(token), TTL);
        timer.unref();
        this.entries.set(token, { bytes, timer });
        return { resultToken: token, resultBytes: bytes };
    }

    read(value: unknown): { data: string; next: number | null } {
        if (value === null || typeof value !== "object" || Array.isArray(value)) throw new NotesRefusal("invalid result request", 400);
        const { token, offset } = value as Record<string, unknown>;
        if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token) || !Number.isSafeInteger(offset) || (offset as number) < 0) throw new NotesRefusal("invalid result request", 400);
        const entry = this.entries.get(token);
        if (entry === undefined) throw new NotesRefusal("invalid result token or offset", 404);
        if ((offset as number) >= entry.bytes) throw new NotesRefusal("invalid result token or offset", 400);
        const size = Math.min(65536, entry.bytes - (offset as number));
        const buffer = Buffer.alloc(size);
        const fd = openSync(join(this.directory, token), "r");
        try {
            if (readSync(fd, buffer, 0, size, offset as number) !== size) throw new Error("incomplete image upload result");
        } finally { closeSync(fd); }
        const next = (offset as number) + size;
        if (next === entry.bytes) this.remove(token);
        return { data: buffer.toString("base64"), next: next === entry.bytes ? null : next };
    }

    cleanup(): void {
        let names: string[];
        try { names = readdirSync(this.root); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
        for (const name of names) {
            const match = /^([1-9][0-9]*)-[0-9a-f]{32}$/.exec(name);
            if (!match) continue;
            const pid = Number(match[1]);
            if (!Number.isSafeInteger(pid) || pid === process.pid) continue;
            try { process.kill(pid, 0); } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ESRCH") rmSync(join(this.root, name), { recursive: true, force: true });
            }
        }
    }

    dispose(): void {
        for (const token of this.entries.keys()) this.remove(token);
        rmSync(this.directory, { recursive: true, force: true });
    }

    private remove(token: string): void {
        const entry = this.entries.get(token);
        if (entry === undefined) return;
        clearTimeout(entry.timer);
        this.entries.delete(token);
        try { rmSync(join(this.directory, token), { force: true }); } catch (error) { console.error("Notes result cleanup failed:", error); }
    }
}
