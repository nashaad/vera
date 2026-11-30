import { NotesRefusal } from "./store/refusal.ts";
import { createHash, randomUUID } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_IMAGE_BYTES, validateImage } from "./image-validation.ts";
import { parseUploadManifest, type UploadManifest } from "./upload-manifest.ts";

interface StagedImage {
    readonly filename: string;
    readonly dev: number;
    readonly ino: number;
    readonly checkDirectory: () => void;
    readonly hash: string;
    readonly mime: string;
    readonly size: number;
}
interface StagedUpload {
    readonly manifest: UploadManifest;
    readonly directory: string;
    readonly files: Map<string, StagedImage>;
    readonly checkDirectory: () => void;
    cancelled: boolean;
    committed: boolean;
    timer: ReturnType<typeof setTimeout>;
    busy: boolean;
}

export class UploadStaging {
    private readonly uploads = new Map<string, StagedUpload>();
    private readonly root: string;
    private readonly profile: string;
    private disposed = false;

    constructor(profile: string, private readonly newName: () => string = randomUUID) {
        this.profile = profile;
        this.root = join(profile, "image-staging");
    }

    cleanStale(): void {
        this.prepareRoot();
        for (const entry of readdirSync(this.root, { withFileTypes: true })) {
            const match = /^upload-([1-9][0-9]*)-[a-zA-Z0-9]{6}$/.exec(entry.name);
            if (!entry.isDirectory() || match === null || Number(match[1]) === process.pid) continue;
            try { process.kill(Number(match[1]), 0); }
            catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") rmSync(join(this.root, entry.name), { recursive: true, force: true }); }
        }
    }

    start(value: unknown): string {
        if (this.disposed || this.uploads.size >= 64) throw new NotesRefusal("too many uploads in progress", this.disposed ? 409 : 413);
        const manifest = parseUploadManifest(value);
        this.prepareRoot();
        const profileStat = this.checkOwnedDirectory(this.profile);
        const rootStat = this.checkOwnedDirectory(this.root);
        const directory = mkdtempSync(join(this.root, `upload-${process.pid}-`));
        const dirStat = this.checkOwnedDirectory(directory);
        const checkDirectory = () => {
            for (const [path, expected] of [[this.profile, profileStat], [this.root, rootStat], [directory, dirStat]] as const) {
                const actual = this.checkOwnedDirectory(path);
                if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Error("staging directory changed");
            }
        };
        const id = randomUUID();
        const upload: StagedUpload = { manifest, directory, checkDirectory, cancelled: false, committed: false, files: new Map(), timer: undefined as unknown as ReturnType<typeof setTimeout>, busy: false };
        this.uploads.set(id, upload);
        this.refresh(id, upload);
        return id;
    }

    async image(id: string, path: unknown, data: unknown): Promise<void> {
        const upload = this.require(id);
        if (upload.busy) throw new NotesRefusal("upload is busy", 409);
        upload.busy = true;
        clearTimeout(upload.timer);
        let fd: number | undefined;
        let temporary: string | undefined;
        let preserveDirectory = false;
        try {
            const image = upload.manifest.images.find((entry) => entry.path === path);
            if (typeof path !== "string" || !image || upload.files.has(path) || typeof data !== "string" || data.length > 13981016) throw new NotesRefusal("invalid image upload", typeof data === "string" && data.length > 13981016 ? 413 : 400);
            const bytes = Buffer.from(data, "base64");
            if (bytes.length !== image.size || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== data) throw new NotesRefusal("invalid image size or encoding", bytes.length > MAX_IMAGE_BYTES ? 413 : 400);
            const mime = await validateImage(bytes, image.name);
            this.checkCancelled(upload);
            upload.checkDirectory();
            const hash = createHash("sha256").update(bytes).digest("hex");
            temporary = join(upload.directory, this.newName());
            try {
                fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "EEXIST") { temporary = undefined; preserveDirectory = true; throw new Error("staging temporary name already exists"); }
                throw error;
            }
            writeFileSync(fd, bytes);
            const stat = fstatSync(fd);
            const pathStat = lstatSync(temporary);
            if (!stat.isFile() || !pathStat.isFile() || stat.dev !== pathStat.dev || stat.ino !== pathStat.ino) throw new Error("staged image changed");
            closeSync(fd);
            fd = undefined;
            upload.checkDirectory();
            this.checkCancelled(upload);
            const filename = join(upload.directory, this.newName());
            try {
                lstatSync(filename);
                preserveDirectory = true;
                throw new Error("staging final name already exists");
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            }
            renameSync(temporary, filename);
            temporary = filename;
            const finalStat = lstatSync(filename);
            if (!finalStat.isFile() || finalStat.dev !== stat.dev || finalStat.ino !== stat.ino) throw new Error("staged image changed after rename");
            temporary = undefined;
            upload.files.set(path, { filename, dev: stat.dev, ino: stat.ino, checkDirectory: upload.checkDirectory, hash, mime, size: bytes.length });
        } catch (error) {
            if (fd !== undefined) closeSync(fd);
            if (temporary !== undefined) {
                try { upload.checkDirectory(); unlinkSync(temporary); } catch {}
            }
            this.remove(id, upload, preserveDirectory);
            throw error;
        } finally {
            upload.busy = false;
            if (this.uploads.has(id)) {
                if (this.disposed || upload.cancelled) this.remove(id, upload);
                else this.refresh(id, upload);
            }
        }
    }

    async finish<T>(id: string, action: (upload: { manifest: UploadManifest; files: ReadonlyMap<string, StagedImage>; checkCancelled: () => void; commit: () => void }) => Promise<T>): Promise<T> {
        const upload = this.require(id);
        if (upload.busy) throw new NotesRefusal("upload is busy", 409);
        upload.busy = true;
        clearTimeout(upload.timer);
        try {
            if (upload.files.size !== upload.manifest.images.length) throw new NotesRefusal("upload is incomplete", 409);
            const result = await action({ ...upload, checkCancelled: () => this.checkCancelled(upload), commit: () => { this.checkCancelled(upload); upload.committed = true; } });
            this.checkCancelled(upload);
            return result;
        } finally { this.remove(id, upload); }
    }

    abort(id: string): void {
        const upload = this.uploads.get(id);
        if (!upload) return;
        if (!upload.committed) upload.cancelled = true;
        if (!upload.busy) this.remove(id, upload);
    }
    dispose(): void {
        this.disposed = true;
        for (const [id, upload] of this.uploads) {
            if (!upload.committed) upload.cancelled = true;
            if (!upload.busy) this.remove(id, upload);
        }
    }
    private remove(id: string, upload: StagedUpload, preserveDirectory = false): void {
        this.uploads.delete(id);
        clearTimeout(upload.timer);
        try { upload.checkDirectory(); } catch { return; }
        if (preserveDirectory) {
            for (const file of upload.files.values()) {
                try { unlinkSync(file.filename); } catch {}
            }
            try { rmdirSync(upload.directory); } catch {}
        } else rmSync(upload.directory, { recursive: true, force: true });
    }
    private checkOwnedDirectory(path: string) {
        let stat;
        try { stat = lstatSync(path); } catch { throw new Error("staging directory changed or inaccessible"); }
        if (!stat.isDirectory() || stat.isSymbolicLink() || typeof process.getuid !== "function" || stat.uid !== process.getuid()) throw new Error("invalid image staging root or directory changed or has wrong owner");
        return stat;
    }
    private prepareRoot(): void {
        this.checkOwnedDirectory(this.profile);
        try { mkdirSync(this.root, { mode: 0o700 }); } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
        const stat = this.checkOwnedDirectory(this.root);
        if ((stat.mode & 0o777) !== 0o700) throw new Error("image staging directory is not private");
    }
    private checkCancelled(upload: StagedUpload): void {
        if (upload.cancelled) throw new NotesRefusal("upload cancelled", 409);
    }
    private refresh(id: string, upload: StagedUpload): void {
        clearTimeout(upload.timer);
        upload.timer = setTimeout(() => { if (!upload.busy) this.remove(id, upload); }, 24 * 60 * 60 * 1000);
        upload.timer.unref();
    }
    private require(id: string): StagedUpload {
        const upload = this.uploads.get(id);
        if (!upload) throw new NotesRefusal("unknown upload", 404);
        return upload;
    }
}

export function stagedBytes(file: StagedImage): Buffer {
    file.checkDirectory();
    const fd = openSync(file.filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.dev !== file.dev || stat.ino !== file.ino || stat.size !== file.size) throw new Error("staged image changed");
        const bytes = Buffer.alloc(file.size);
        let offset = 0;
        while (offset < bytes.length) {
            const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
            if (count === 0) throw new Error("staged image changed");
            offset += count;
        }
        file.checkDirectory();
        if (createHash("sha256").update(bytes).digest("hex") !== file.hash) throw new Error("staged image changed");
        return bytes;
    } finally { closeSync(fd); }
}
