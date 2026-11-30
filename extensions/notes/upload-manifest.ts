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
        throw new Error("file path exceeds the 1,024 byte limit");
    }
    if (typeof input.name !== "string" || !safeImagePath(input.name) || input.name.includes("/") || extname(input.name).toLowerCase() !== ".md") {
        throw new Error("invalid Markdown filename");
    }
    if (typeof input.sourcePath !== "string" || !sourcePathValid(input.sourcePath) || posix.basename(input.sourcePath) !== input.name) throw new Error("invalid Markdown source path");
    if (!Number.isSafeInteger(input.textSize) || (input.textSize as number) < 0 || (input.textSize as number) > MAX_NOTE_BYTES) {
        throw new Error("note text exceeds 1 MiB or has an invalid size");
    }
    if (input.doc !== undefined && (typeof input.doc !== "string" || !/^note_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(input.doc))) {
        throw new Error("invalid note identifier");
    }
    if (input.doc !== undefined ? !Number.isSafeInteger(input.baseRev) || (input.baseRev as number) < 1 : input.baseRev !== undefined) {
        throw new Error("invalid base revision");
    }
    if (!Array.isArray(input.images)) throw new Error("invalid image manifest");
    if (input.images.length > MAX_UPLOAD_IMAGES) throw new Error("upload exceeds the 200 image limit");
    const paths = new Map<string, { name: string; size: number }>();
    const references = new Set<string>();
    const portablePaths = new PortableFilePaths();
    portablePaths.add(input.sourcePath);
    let metadataBytes = 0;
    let imageBytes = 0;
    const images = input.images.map((value: unknown): UploadImage => {
        const image = object(value);
        if (typeof image.path !== "string") throw new Error("invalid image path");
        const entry = resolveImagePath(input.sourcePath as string, image.path);
        if (typeof image.name === "string" && Buffer.byteLength(image.name) > MAX_IMAGE_PATH_BYTES) throw new Error("file path exceeds the 1,024 byte limit");
        if (typeof image.name !== "string" || !safeImagePath(image.name) || image.name.includes("/")) throw new Error("invalid image filename");
        metadataBytes += Buffer.byteLength(image.path) + Buffer.byteLength(image.name) + 32;
        if (metadataBytes > MAX_NOTE_BYTES) throw new Error("image manifest exceeds 1 MiB");
        if (!Number.isSafeInteger(image.size) || (image.size as number) < 0 || (image.size as number) > MAX_IMAGE_BYTES) {
            throw new Error("image exceeds 10 MiB or has an invalid size");
        }
        imageBytes += image.size as number;
        if (imageBytes > MAX_UPLOAD_IMAGE_BYTES) throw new Error("upload images exceed the 128 MiB limit");
        if (imageMime(entry) !== imageMime(image.name)) throw new Error("image path and filename types differ");
        const previous = paths.get(entry);
        if (references.has(image.path) || (previous !== undefined && (previous.name !== image.name || previous.size !== image.size))
            || (previous === undefined && !portablePaths.add(entry))) throw new Error("duplicate upload path");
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
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid upload manifest");
    return value as Record<string, unknown>;
}
