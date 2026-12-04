import { NotesRefusal } from "./store/refusal.ts";
import { extname } from "node:path";
import { MAX_IMAGE_PATH_BYTES, MAX_NOTE_BYTES, MAX_UPLOAD_IMAGES, MAX_UPLOAD_IMAGE_BYTES } from "./limits.ts";
import { imageMime, MAX_IMAGE_BYTES, safeImagePath } from "./image-validation.ts";
import { resolveImagePath, sourcePathValid } from "./image-path.ts";
import { posix } from "node:path";
import { PortableFilePaths } from "./portable-paths.ts";

export interface UploadImage {
    readonly path: string;
    readonly name: string;
    readonly size: number;
}

export interface UploadManifest {
    readonly doc?: string;
    readonly baseRev?: number;
    readonly name: string;
    readonly sourcePath: string;
    readonly textSize: number;
    readonly images: readonly UploadImage[];
}

export function parseUploadManifest(value: unknown): UploadManifest {
    const input = object(value);
    if ((typeof input.name === "string" && Buffer.byteLength(input.name) > MAX_IMAGE_PATH_BYTES)
        || (typeof input.sourcePath === "string" && Buffer.byteLength(input.sourcePath) > MAX_IMAGE_PATH_BYTES)) {
        throw new NotesRefusal("file path exceeds the 1,024 byte limit", 413);
    }
    if (typeof input.name !== "string" || !safeImagePath(input.name) || input.name.includes("/") || extname(input.name).toLowerCase() !== ".md") {
        throw new NotesRefusal("invalid Markdown filename", 400);
    }
    if (typeof input.sourcePath !== "string" || !sourcePathValid(input.sourcePath) || posix.basename(input.sourcePath) !== input.name) throw new NotesRefusal("invalid Markdown source path", 400);
    if (!Number.isSafeInteger(input.textSize) || (input.textSize as number) < 0 || (input.textSize as number) > MAX_NOTE_BYTES) {
        throw new NotesRefusal("note text exceeds 1 MiB or has an invalid size", typeof input.textSize === "number" && input.textSize > MAX_NOTE_BYTES ? 413 : 400);
    }
    if (input.doc !== undefined && (typeof input.doc !== "string" || !/^note_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(input.doc))) {
        throw new NotesRefusal("invalid note identifier", 400);
    }
    if (input.doc !== undefined ? !Number.isSafeInteger(input.baseRev) || (input.baseRev as number) < 1 : input.baseRev !== undefined) {
        throw new NotesRefusal("invalid base revision", 400);
    }
    if (!Array.isArray(input.images)) throw new NotesRefusal("invalid image manifest", 400);
    if (input.images.length > MAX_UPLOAD_IMAGES) throw new NotesRefusal("upload exceeds the 200 image limit", 413);
    const paths = new Map<string, { name: string; size: number }>();
    const references = new Set<string>();
    const portablePaths = new PortableFilePaths();
    portablePaths.add(input.sourcePath);
    let metadataBytes = 0;
    let imageBytes = 0;
    const images = input.images.map((value: unknown): UploadImage => {
        const image = object(value);
        if (typeof image.path !== "string") throw new NotesRefusal("invalid image path", 400);
        const entry = resolveImagePath(input.sourcePath as string, image.path);
        if (typeof image.name === "string" && Buffer.byteLength(image.name) > MAX_IMAGE_PATH_BYTES) throw new NotesRefusal("file path exceeds the 1,024 byte limit", 413);
        if (typeof image.name !== "string" || !safeImagePath(image.name) || image.name.includes("/")) throw new NotesRefusal("invalid image filename", 400);
        metadataBytes += Buffer.byteLength(image.path) + Buffer.byteLength(image.name) + 32;
        if (metadataBytes > MAX_NOTE_BYTES) throw new NotesRefusal("image manifest exceeds 1 MiB", 413);
        if (!Number.isSafeInteger(image.size) || (image.size as number) < 0 || (image.size as number) > MAX_IMAGE_BYTES) {
            throw new NotesRefusal("image exceeds 10 MiB or has an invalid size", typeof image.size === "number" && image.size > MAX_IMAGE_BYTES ? 413 : 400);
        }
        imageBytes += image.size as number;
        if (imageBytes > MAX_UPLOAD_IMAGE_BYTES) throw new NotesRefusal("upload images exceed the 128 MiB limit", 413);
        if (imageMime(entry) !== imageMime(image.name)) throw new NotesRefusal("image path and filename types differ", 400);
        const previous = paths.get(entry);
        if (references.has(image.path) || (previous !== undefined && (previous.name !== image.name || previous.size !== image.size))
            || (previous === undefined && !portablePaths.add(entry))) throw new NotesRefusal("duplicate upload path", 400);
        references.add(image.path);
        paths.set(entry, { name: image.name, size: image.size as number });
        return { path: image.path, name: image.name, size: image.size as number };
    });
    return {
        doc: input.doc as string | undefined,
        baseRev: input.baseRev as number | undefined,
        name: input.name,
        sourcePath: input.sourcePath,
        textSize: input.textSize as number,
        images,
    };
}

function object(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new NotesRefusal("invalid upload manifest", 400);
    return value as Record<string, unknown>;
}
