import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import { LEGACY_IMAGE_BYTES, MAX_IMAGE_BYTES, MAX_NOTE_BYTES } from "./limits.ts";
import { decodePageRefusal } from "./page-refusal.ts";
import { notesClient } from "./notes-client.ts";
import { NotesRefusal } from "./store/refusal.ts";

const JSON_LIMIT = MAX_NOTE_BYTES * 6 + 256 * 1024;
const ITEM_ID = /^img_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

class ValidationError extends Error {
    constructor(message: string, readonly status?: 400 | 404 | 409 | 413 | 415) {
        super(message);
    }
}

const HOST_VALIDATION_ERRORS: Readonly<Record<string, string>> = {
    "image is empty": "That image is empty.",
    "image exceeds the 1 MiB stored limit": "The image is still larger than 1 MB after resizing.",
    "GIF images must be 500 KB or smaller": "GIF images must be 500 KB or smaller.",
    "SVG images cannot be uploaded": "SVG images cannot be inserted. Use PNG, JPEG, GIF or WebP.",
    "unsupported image type": "Use a PNG, JPEG, GIF or WebP image.",
    "invalid note text size": "The note exceeds 1 MiB.",
    "note exceeds the 1,000 image link limit": "The note exceeds the 1,000 image link limit.",
    "file path exceeds the 1,024 byte limit": "File path exceeds the 1,024 byte limit.",
    "note images exceed the 120 MiB limit": "The note's images exceed the 120 MiB limit.",
};

interface ExportMeta {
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

interface TextChunk {
    readonly data: string;
    readonly next: number | null;
}

export function installImageRoutes(page: VeraAnnexPageApi): void {
    page.route("image-upload", (request, url) => post(request, async () => {
        const doc = requiredQuery(url, "doc");
        if (request.body === null) throw new ValidationError("That image is empty.", 400);
        const bytes = await readBody(request, MAX_IMAGE_BYTES);
        return await host(page, "image-upload", { doc, data: bytes.toString("base64") }, request.signal);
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

async function exportMeta(page: VeraAnnexPageApi, doc: string, signal: AbortSignal): Promise<ExportMeta> {
    const value = object(await host(page, "export-meta", { doc }, signal));
    if (typeof value.title !== "string" || !Number.isSafeInteger(value.rev) || (value.rev as number) < 1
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
        || !Number.isSafeInteger(item.size) || (item.size as number) < 0 || (item.size as number) > LEGACY_IMAGE_BYTES) {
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

async function host(page: VeraAnnexPageApi, name: string, value: unknown, signal: AbortSignal): Promise<JsonValue> {
    const result = await notesClient(page).request(name, value as JsonValue, AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
    const refusal = decodePageRefusal(result);
    if (refusal === undefined) return result;
    if (Object.hasOwn(HOST_VALIDATION_ERRORS, refusal.message)) {
        throw new ValidationError(HOST_VALIDATION_ERRORS[refusal.message]!, refusal.status);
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
