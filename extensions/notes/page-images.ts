import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";
import { resolveImagePath, sourcePathValid } from "./image-path.ts";
import { MAX_NOTE_BYTES } from "./limits.ts";
import { MAX_IMAGE_BYTES } from "./image-validation.ts";
import { zipStream, type ZipEntry } from "./zip-stream.ts";

const JSON_LIMIT = MAX_NOTE_BYTES * 6 + 256 * 1024;
const ITEM_ID = /^img_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

interface ExportMeta {
    readonly name: string;
    readonly title: string;
    readonly rev: number;
    readonly textSize: number;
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
            const bytes = await readBody(request, MAX_IMAGE_BYTES);
            return await host(page, "image-upload-image", { uploadId, path, data: bytes.toString("base64") }, request.signal);
        } catch (error) {
            await host(page, "image-upload-abort", { uploadId }, AbortSignal.timeout(30_000)).catch(() => {});
            throw error;
        }
    }));
    page.route("upload-finish", (request) => post(request, async () => {
        const input = object(await readJson(request));
        const uploadId = stringField(input, "uploadId");
        try {
            if (typeof input.text !== "string") throw new Error("Invalid text.");
            const result = await host(page, "image-upload-finish", { uploadId, text: input.text }, request.signal);
            return await uploadResult(page, result, request.signal);
        } catch (error) {
            await host(page, "image-upload-abort", { uploadId }, AbortSignal.timeout(30_000)).catch(() => {});
            throw error;
        }
    }));
    page.route("upload-abort", (request) => post(request, async () => {
        const input = object(await readJson(request));
        return await host(page, "image-upload-abort", { uploadId: stringField(input, "uploadId") }, request.signal);
    }));
    page.route("read", (request) => post(request, async () => {
        const input = object(await readJson(request));
        const doc = stringField(input, "id");
        const meta = await exportMeta(page, doc, request.signal);
        const data = new Uint8Array(meta.textSize);
        let offset = 0;
        for await (const chunk of noteText(page, doc, meta.rev, meta.textSize, request.signal)) {
            data.set(chunk, offset);
            offset += chunk.length;
        }
        if (offset !== meta.textSize) throw new Error("Note text could not be read completely.");
        return { rev: meta.rev, title: meta.title, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data) };
    }, 500));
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
            return errorResponse(message(error), 404);
        }
    });
    page.route("export", async (request, url) => {
        if (request.method !== "GET") return errorResponse("use GET", 405);
        try {
            const doc = requiredQuery(url, "doc");
            const meta = await exportMeta(page, doc, request.signal);
            return new Response(zipStream(exportEntries(page, doc, meta, request.signal)), {
                headers: { "content-type": "application/zip", "cache-control": "no-store", "x-content-type-options": "nosniff" },
            });
        } catch (error) {
            return errorResponse(message(error), 400);
        }
    });
}

async function* exportEntries(page: VeraAnnexPageApi, doc: string, meta: ExportMeta, signal: AbortSignal): AsyncGenerator<ZipEntry> {
    yield { path: meta.name, size: meta.textSize, body: Readable.toWeb(Readable.from(noteText(page, doc, meta.rev, meta.textSize, signal))) as ReadableStream<Uint8Array> };
    const seen = new Map<string, string>();
    let after: string | undefined;
    do {
        const result = object(await host(page, "export-links", { doc, rev: meta.rev, ...(after === undefined ? {} : { after }) }, signal)) as unknown as ExportPage;
        if (!Array.isArray(result.items) || result.items.length > 100) throw new Error("Invalid image listing.");
        for (const value of result.items) {
            const item = imageRecord(value);
            const entry = resolveImagePath(meta.name, item.path);
            const previous = seen.get(entry);
            if (previous !== undefined) {
                if (previous !== item.id) throw new Error("Two images use the same export path.");
                continue;
            }
            if (entry === meta.name) throw new Error("An image uses the Markdown export path.");
            seen.set(entry, item.id);
            yield { path: entry, size: item.size, body: await imageStream(page.storage.profile, item) };
        }
        const next = result.next;
        if (next !== undefined && next !== null && (typeof next !== "string" || !next || next === after)) throw new Error("Invalid image page cursor.");
        after = next ?? undefined;
    } while (after !== undefined);
}

async function* noteText(page: VeraAnnexPageApi, doc: string, rev: number, size: number, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    let offset = 0;
    while (offset < size) {
        const result = object(await host(page, "export-chunk", { doc, rev, offset }, signal)) as unknown as TextChunk;
        if (typeof result.data !== "string" || result.data.length > 90_000) throw new Error("Invalid note text chunk.");
        const bytes = Buffer.from(result.data, "base64");
        if (bytes.length === 0 || bytes.length > 64 * 1024 || offset + bytes.length > size) throw new Error("Invalid note text chunk size.");
        offset += bytes.length;
        if (result.next !== (offset === size ? null : offset)) throw new Error("Invalid note text cursor.");
        yield bytes;
    }
}

async function exportMeta(page: VeraAnnexPageApi, doc: string, signal: AbortSignal): Promise<ExportMeta> {
    const value = object(await host(page, "export-meta", { doc }, signal));
    if (typeof value.name !== "string" || !sourcePathValid(value.name) || typeof value.title !== "string"
        || !Number.isSafeInteger(value.rev) || (value.rev as number) < 1
        || !Number.isSafeInteger(value.textSize) || (value.textSize as number) < 0 || (value.textSize as number) > MAX_NOTE_BYTES) {
        throw new Error("Invalid note export information.");
    }
    return value as unknown as ExportMeta;
}

function imageRecord(value: unknown): ExportImage {
    const item = object(value);
    if (typeof item.id !== "string" || !ITEM_ID.test(item.id) || typeof item.path !== "string"
        || typeof item.mime !== "string" || !/^image\/(?:png|jpeg|gif|webp|svg\+xml)$/.test(item.mime)
        || !Number.isSafeInteger(item.size) || (item.size as number) < 0 || (item.size as number) > 10 * 1024 * 1024) {
        throw new Error("Invalid image item.");
    }
    return item as unknown as ExportImage;
}

async function imageStream(profile: string, item: ExportImage): Promise<ReadableStream<Uint8Array>> {
    const file = await open(join(profile, "images", item.id), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== item.size) throw new Error("Image file is missing or has changed.");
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
        throw new Error("Invalid upload result.");
    }
    const size = resultBytes as number;
    const data = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
        const chunk = object(await host(page, "image-upload-result", { token: resultToken, offset }, signal));
        if (typeof chunk.data !== "string" || chunk.data.length > 87384 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(chunk.data)) throw new Error("Invalid upload result chunk.");
        const bytes = Buffer.from(chunk.data, "base64");
        const expected = Math.min(65536, size - offset);
        if (bytes.length !== expected || bytes.toString("base64") !== chunk.data) throw new Error("Invalid upload result chunk size.");
        bytes.copy(data, offset);
        offset += bytes.length;
        if (chunk.next !== (offset === size ? null : offset)) throw new Error("Invalid upload result cursor.");
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)) as unknown;
}

async function host(page: VeraAnnexPageApi, name: string, value: unknown, signal: AbortSignal): Promise<JsonValue> {
    return page.host.request(name, value as JsonValue, AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
}

async function post(request: Request, action: () => Promise<unknown>, errorStatus = 400): Promise<Response> {
    if (request.method !== "POST") return errorResponse("use POST", 405);
    try {
        return Response.json(await action(), { headers: { "cache-control": "no-store" } });
    } catch (error) {
        return errorResponse(message(error), errorStatus);
    }
}

async function readBody(request: Request, limit: number): Promise<Buffer> {
    if (request.body === null) throw new Error("Missing request body.");
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const result = await reader.read();
            if (result.done) break;
            size += result.value.length;
            if (size > limit) throw new Error("Notes request is too large.");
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
    return JSON.parse((await readBody(request, JSON_LIMIT)).toString("utf8")) as unknown;
}

function object(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Notes request.");
    return value as Record<string, unknown>;
}

function stringField(value: Record<string, unknown>, field: string): string {
    const result = value[field];
    if (typeof result !== "string" || !result) throw new Error(`Invalid ${field}.`);
    return result;
}

function requiredQuery(url: URL, name: string): string {
    const value = url.searchParams.get(name);
    if (value === null || !value) throw new Error(`Missing ${name}.`);
    return value;
}

function message(error: unknown): string {
    return error instanceof Error && error.message ? error.message : "Notes request failed.";
}

function errorResponse(error: string, status: number): Response {
    return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
}
