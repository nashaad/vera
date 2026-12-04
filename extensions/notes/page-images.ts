import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import { LINK_INDEX_EXPORT_MESSAGE } from "./block-frontmatter.ts";
import { resolveImagePath, sourcePathValid } from "./image-path.ts";
import { MAX_NOTE_BYTES } from "./limits.ts";
import { MAX_IMAGE_BYTES } from "./image-validation.ts";
import { PortableFilePaths } from "./portable-paths.ts";
import { UPLOAD_OPEN_CONFLICTS_ERROR } from "./upload-errors.ts";
import { zipStream, type ZipEntry } from "./zip-stream.ts";
import { decodePageRefusal } from "./page-refusal.ts";
import { notesClient } from "./notes-client.ts";
import { NotesRefusal } from "./store/refusal.ts";

const JSON_LIMIT = MAX_NOTE_BYTES * 6 + 256 * 1024;
const ITEM_ID = /^img_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

class ValidationError extends Error {
    constructor(message: string, readonly status?: 400 | 404 | 409 | 413) {
        super(message);
    }
}

const HOST_VALIDATION_ERRORS: Readonly<Record<string, string>> = {
    "This note changed. Upload again.": "This note changed. Upload again.",
    [UPLOAD_OPEN_CONFLICTS_ERROR]: UPLOAD_OPEN_CONFLICTS_ERROR,
    "image path contains a Markdown directory": "Image path contains a Markdown directory.",
    "invalid Markdown filename": "Invalid Markdown filename.",
    "invalid Markdown source path": "Invalid Markdown source path.",
    "note text exceeds 1 MiB or has an invalid size": "Note text exceeds 1 MiB or has an invalid size.",
    "invalid note text size": "The exported note exceeds 1 MiB.",
    [LINK_INDEX_EXPORT_MESSAGE]: LINK_INDEX_EXPORT_MESSAGE,
    "invalid note identifier": "Invalid note identifier.",
    "invalid base revision": "Invalid base revision.",
    "invalid image manifest": "Invalid image manifest.",
    "invalid upload manifest": "Invalid upload manifest.",
    "invalid image path": "Invalid image path.",
    "image path escapes folder": "Image path escapes the folder.",
    "invalid image filename": "Invalid image filename.",
    "image manifest exceeds 1 MiB": "Image manifest exceeds 1 MiB.",
    "image exceeds 10 MiB or has an invalid size": "Image exceeds 10 MiB or has an invalid size.",
    "image path and filename types differ": "Image path and filename types differ.",
    "duplicate upload path": "duplicate upload path",
    "unsupported image extension": "Unsupported image extension.",
    "note exceeds the 1,000 image link limit": "The note exceeds the 1,000 image link limit.",
    "file path exceeds the 1,024 byte limit": "File path exceeds the 1,024 byte limit.",
    "note exceeds the 500 image item limit": "The note exceeds the 500 image item limit.",
    "note images exceed the 120 MiB limit": "The note's images exceed the 120 MiB limit.",
    "invalid image content": "The image content is invalid.",
    "image content does not match its extension": "The image content does not match its extension.",
    "upload exceeds the 200 image limit": "An upload can include at most 200 images.",
    "upload images exceed the 128 MiB limit": "Upload images exceed the 128 MiB limit.",
};

interface ExportMeta {
    readonly name: string;
    readonly title: string;
    readonly rev: number;
    readonly textSize: number;
    readonly token: string;
}

interface ExportImage {
    readonly path: string;
    readonly id: string;
    readonly mime: string;
    readonly size: number;
}

interface ExportPage {
    readonly items: readonly ExportImage[];
    readonly next?: string | null;
}

interface TextChunk {
    readonly data: string;
    readonly next: number | null;
}

export function installImageRoutes(page: VeraAnnexPageApi): void {
    page.route("upload-start", (request) => post(request, async () => {
        return await host(page, "image-upload-start", { manifest: await readJson(request) }, request.signal);
    }));
    page.route("upload-image", (request, url) => post(request, async () => {
        const uploadId = requiredQuery(url, "upload");
        const path = requiredQuery(url, "path");
        try {
            if (request.body === null) throw new ValidationError("That file is empty.", 400);
            const bytes = await readBody(request, MAX_IMAGE_BYTES);
            if (bytes.length === 0) throw new ValidationError("That file is empty.", 400);
            return await host(page, "image-upload-image", { uploadId, path, data: bytes.toString("base64") }, request.signal);
        } catch (error) {
            await host(page, "image-upload-abort", { uploadId }, AbortSignal.timeout(30_000)).catch(() => {});
            throw error;
        }
    }));
    page.route("upload-finish", (request) => post(request, async () => {
        const input = requestObject(await readJson(request));
        const uploadId = stringField(input, "uploadId");
        try {
            if (typeof input.text !== "string") throw new ValidationError("Invalid text.", 400);
            const result = await host(page, "image-upload-finish", { uploadId, text: input.text }, request.signal);
            return await uploadResult(page, result, request.signal);
        } catch (error) {
            await host(page, "image-upload-abort", { uploadId }, AbortSignal.timeout(30_000)).catch(() => {});
            throw error;
        }
    }));
    page.route("upload-abort", (request) => post(request, async () => {
        const input = requestObject(await readJson(request));
        return await host(page, "image-upload-abort", { uploadId: stringField(input, "uploadId") }, request.signal);
    }));
    page.route("read", (request) => post(request, async () => {
        const input = requestObject(await readJson(request));
        const doc = stringField(input, "id");
        const meta = await exportMeta(page, doc, request.signal);
        try {
            const data = new Uint8Array(meta.textSize);
            let offset = 0;
            for await (const chunk of noteText(page, doc, meta, request.signal)) {
                data.set(chunk, offset);
                offset += chunk.length;
            }
            if (offset !== meta.textSize) throw new ValidationError("Note text could not be read completely.");
            return { rev: meta.rev, title: meta.title, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data) };
        } finally {
            await closeExport(page, meta.token);
        }
    }));
    page.route("image", async (request, url) => {
        if (request.method !== "GET") return errorResponse("use GET", 405);
        try {
            const doc = requiredQuery(url, "doc");
            const path = requiredQuery(url, "path");
            const item = imageRecord({ ...object(await host(page, "image-lookup", { doc, path }, request.signal)), path });
            const body = await imageStream(page.storage.profile, item);
            return new Response(body, {
                headers: {
                    "content-type": item.mime,
                    "content-length": String(item.size),
                    "cache-control": "no-store",
                    "x-content-type-options": "nosniff",
                    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                },
            });
        } catch (error) {
            return errorResponse(message(error), refusalStatus(error));
        }
    });
    page.route("export", async (request, url) => {
        if (request.method !== "GET") return errorResponse("use GET", 405);
        try {
            const doc = requiredQuery(url, "doc");
            if (url.searchParams.get("check") === "1") {
                const result = object(await host(page, "export-meta", { doc, check_only: true }, request.signal));
                if (result.ready !== true) throw new ValidationError("Invalid note export information.");
                return Response.json({ ready: true }, { headers: { "cache-control": "no-store" } });
            }
            const meta = await exportMeta(page, doc, request.signal, true);
            return new Response(abortOnError(zipStream(exportEntries(page, doc, meta, request.signal)), () => closeExport(page, meta.token)), {
                headers: { "content-type": "application/zip", "cache-control": "no-store", "x-content-type-options": "nosniff" },
            });
        } catch (error) {
            return errorResponse(message(error), refusalStatus(error));
        }
    });
}

async function* exportEntries(page: VeraAnnexPageApi, doc: string, meta: ExportMeta, signal: AbortSignal): AsyncGenerator<ZipEntry> {
    try {
        yield { path: meta.name, size: meta.textSize, body: Readable.toWeb(Readable.from(noteText(page, doc, meta, signal))) as ReadableStream<Uint8Array> };
        const seen = new Map<string, string>();
        const portable = new PortableFilePaths();
        portable.add(meta.name);
        let after: string | undefined;
        do {
            const result = object(await host(page, "export-links", { doc, rev: meta.rev, token: meta.token, ...(after === undefined ? {} : { after }) }, signal)) as unknown as ExportPage;
            if (!Array.isArray(result.items) || result.items.length > 100) throw new ValidationError("Invalid image listing.");
            for (const value of result.items) {
                const item = imageRecord(value);
                const entry = resolveImagePath(meta.name, item.path);
                const previous = seen.get(entry);
                if (previous !== undefined) {
                    if (previous !== item.id) throw new ValidationError("Two images use the same export path.");
                    continue;
                }
                if (!portable.add(entry)) throw new ValidationError("Two files use conflicting export paths.");
                seen.set(entry, item.id);
                yield { path: entry, size: item.size, body: await imageStream(page.storage.profile, item) };
            }
            const next = result.next;
            if (next !== undefined && next !== null && (typeof next !== "string" || !next || next === after)) throw new ValidationError("Invalid image page cursor.");
            after = next ?? undefined;
        } while (after !== undefined);
    } finally {
        await closeExport(page, meta.token);
    }
}

async function* noteText(page: VeraAnnexPageApi, doc: string, meta: ExportMeta, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    let offset = 0;
    while (offset < meta.textSize) {
        const result = object(await host(page, "export-chunk", { doc, rev: meta.rev, token: meta.token, offset }, signal)) as unknown as TextChunk;
        if (typeof result.data !== "string" || result.data.length > 90_000) throw new ValidationError("Invalid note text chunk.");
        const bytes = Buffer.from(result.data, "base64");
        if (bytes.length === 0 || bytes.length > 64 * 1024 || offset + bytes.length > meta.textSize) throw new ValidationError("Invalid note text chunk size.");
        offset += bytes.length;
        if (result.next !== (offset === meta.textSize ? null : offset)) throw new ValidationError("Invalid note text cursor.");
        yield bytes;
    }
}

async function closeExport(page: VeraAnnexPageApi, token: string): Promise<void> {
    await host(page, "export-close", { token }, AbortSignal.timeout(5_000)).catch(() => {});
}

function abortOnError(body: ReadableStream<Uint8Array>, close: () => Promise<void>): ReadableStream<Uint8Array> {
    const reader = body.getReader();
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const chunk = await reader.read();
                if (chunk.done) {
                    controller.close();
                    await close();
                } else controller.enqueue(chunk.value);
            } catch {
                controller.error(new Error("Notes export failed."));
                await close();
            }
        },
        async cancel(reason) {
            try { await reader.cancel(reason); } finally { await close(); }
        },
    }, { highWaterMark: 0 });
}

async function exportMeta(page: VeraAnnexPageApi, doc: string, signal: AbortSignal, frontmatter = false): Promise<ExportMeta> {
    const value = object(await host(page, "export-meta", { doc, ...(frontmatter ? { frontmatter: true } : {}) }, signal));
    if (typeof value.name !== "string" || !sourcePathValid(value.name) || typeof value.title !== "string"
        || !Number.isSafeInteger(value.rev) || (value.rev as number) < 1
        || !Number.isSafeInteger(value.textSize) || (value.textSize as number) < 0 || (value.textSize as number) > MAX_NOTE_BYTES
        || typeof value.token !== "string" || !/^[0-9a-f]{64}$/.test(value.token)) {
        if (typeof value.token === "string" && /^[0-9a-f]{64}$/.test(value.token)) await closeExport(page, value.token);
        throw new ValidationError("Invalid note export information.");
    }
    return value as unknown as ExportMeta;
}

function imageRecord(value: unknown): ExportImage {
    const item = object(value);
    if (typeof item.id !== "string" || !ITEM_ID.test(item.id) || typeof item.path !== "string"
        || typeof item.mime !== "string" || !/^image\/(?:png|jpeg|gif|webp|svg\+xml)$/.test(item.mime)
        || !Number.isSafeInteger(item.size) || (item.size as number) < 0 || (item.size as number) > MAX_IMAGE_BYTES) {
        throw new ValidationError("Invalid image item.");
    }
    return item as unknown as ExportImage;
}

async function imageStream(profile: string, item: ExportImage): Promise<ReadableStream<Uint8Array>> {
    const file = await open(join(profile, "images", item.id), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== item.size) throw new ValidationError("Image file is missing or has changed.");
        return Readable.toWeb(file.createReadStream({ autoClose: true })) as ReadableStream<Uint8Array>;
    } catch (error) {
        await file.close();
        throw error;
    }
}

async function uploadResult(page: VeraAnnexPageApi, value: unknown, signal: AbortSignal): Promise<unknown> {
    const result = object(value);
    if (!("resultToken" in result) && !("resultBytes" in result)) return result;
    const { resultToken, resultBytes } = result;
    if (typeof resultToken !== "string" || !/^[0-9a-f]{64}$/.test(resultToken)
        || !Number.isSafeInteger(resultBytes) || (resultBytes as number) < 900000 || (resultBytes as number) > 12 * 1024 * 1024) {
        throw new ValidationError("Invalid upload result.");
    }
    const size = resultBytes as number;
    const data = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
        const chunk = object(await host(page, "image-upload-result", { token: resultToken, offset }, signal));
        if (typeof chunk.data !== "string" || chunk.data.length > 87384 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(chunk.data)) throw new ValidationError("Invalid upload result chunk.");
        const bytes = Buffer.from(chunk.data, "base64");
        const expected = Math.min(65536, size - offset);
        if (bytes.length !== expected || bytes.toString("base64") !== chunk.data) throw new ValidationError("Invalid upload result chunk size.");
        bytes.copy(data, offset);
        offset += bytes.length;
        if (chunk.next !== (offset === size ? null : offset)) throw new ValidationError("Invalid upload result cursor.");
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)) as unknown;
}

async function host(page: VeraAnnexPageApi, name: string, value: unknown, signal: AbortSignal): Promise<JsonValue> {
    const result = await notesClient(page).request(name, value as JsonValue, AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
    const refusal = decodePageRefusal(result);
    if (refusal === undefined) return result;
    if (Object.hasOwn(HOST_VALIDATION_ERRORS, refusal.message)) {
        throw new ValidationError(HOST_VALIDATION_ERRORS[refusal.message]!, refusal.status);
    }
    if (refusal.message.startsWith("Conflicting frontmatter key: ")) {
        throw new ValidationError("The note has a conflicting block metadata key. Edit it before exporting.", refusal.status);
    }
    throw refusal;
}

async function post(request: Request, action: () => Promise<unknown>): Promise<Response> {
    if (request.method !== "POST") return errorResponse("use POST", 405);
    try {
        return Response.json(await action(), { headers: { "cache-control": "no-store" } });
    } catch (error) {
        return errorResponse(message(error), refusalStatus(error));
    }
}

async function readBody(request: Request, limit: number): Promise<Buffer> {
    if (request.body === null) throw new ValidationError("Missing request body.", 400);
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const result = await reader.read();
            if (result.done) break;
            size += result.value.length;
            if (size > limit) throw new ValidationError("Notes request is too large.", 413);
            chunks.push(result.value);
        }
    } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
    } finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks, size);
}

async function readJson(request: Request): Promise<unknown> {
    const body = await readBody(request, JSON_LIMIT);
    try {
        return JSON.parse(body.toString("utf8")) as unknown;
    } catch (error) {
        if (error instanceof SyntaxError) throw new ValidationError("Notes request failed.", 400);
        throw error;
    }
}

function object(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new ValidationError("Invalid Notes request.");
    return value as Record<string, unknown>;
}

function requestObject(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new ValidationError("Invalid Notes request.", 400);
    return value as Record<string, unknown>;
}

function stringField(value: Record<string, unknown>, field: string): string {
    const result = value[field];
    if (typeof result !== "string" || !result) throw new ValidationError(`Invalid ${field}.`, 400);
    return result;
}

function requiredQuery(url: URL, name: string): string {
    const value = url.searchParams.get(name);
    if (value === null || !value) throw new ValidationError(`Missing ${name}.`, 400);
    return value;
}

function refusalStatus(error: unknown): number {
    if (error instanceof NotesRefusal) return error.status;
    if (error instanceof ValidationError) return error.status ?? 500;
    return 500;
}

function message(error: unknown): string {
    return error instanceof ValidationError ? error.message : "Notes request failed.";
}

function errorResponse(error: string, status: number): Response {
    return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
}
