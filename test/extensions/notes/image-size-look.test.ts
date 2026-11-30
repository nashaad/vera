import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { prepareImport } from "../../../extensions/notes/browser/import-files.ts";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";

function file(path: string, content: string | Uint8Array): File {
    const result = new File([content], path.split("/").at(-1)!);
    Object.defineProperty(result, "webkitRelativePath", { value: path });
    return result;
}

function zipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    const count = view.getUint16(end + 10, true);
    let cursor = view.getUint32(end + 16, true);
    const entries = new Map<string, Uint8Array>();
    for (let index = 0; index < count; index++) {
        expect(view.getUint32(cursor, true)).toBe(0x02014b50);
        const size = view.getUint32(cursor + 24, true);
        const nameLength = view.getUint16(cursor + 28, true);
        const extraLength = view.getUint16(cursor + 30, true);
        const commentLength = view.getUint16(cursor + 32, true);
        const local = view.getUint32(cursor + 42, true);
        const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        entries.set(name, bytes.slice(start, start + size));
        cursor += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

test("@core sized Markdown and wiki images upload and export one file-backed link", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-image-size-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    activate({ storage: { profile: root, machine: root }, onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) } } as never);
    const closePage = activatePage({ storage: { profile: root, machine: root },
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload, {
            signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
        }) } } as never);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const request = input instanceof Request ? new Request(input, init) : new Request(input.toString(), init);
        const url = new URL(request.url);
        const route = routes.get(url.pathname.slice(1));
        if (!route) throw new Error(`Unexpected route: ${url.pathname}`);
        return route(request, url);
    }) as typeof fetch;
    try {
        const text = "\uFEFF# Crow\r\n![map|300](./crow.svg)\r\n![map|300x200](./crow.svg)\r\n![[./crow.svg|400]]\r\n";
        const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
        const markdown = file("root/notes/map.md", text);
        const picture = file("root/notes/crow.svg", bytes);
        const imported = await prepareImport(markdown, [markdown, picture], true);
        expect(imported.images.map(item => item.path)).toEqual(["./crow.svg"]);
        const api = new NotesApi("http://notes.test/");
        const uploaded = await api.upload(imported);
        const id = uploaded.note.id;
        expect((await api.read(id)).text).toBe(text);
        const database = new Database(join(root, "notes.db"), { readonly: true });
        try {
            expect(database.query<{ n: number }, []>("SELECT count(*) AS n FROM image_items").get()!.n).toBe(1);
            expect(database.query<{ n: number }, []>("SELECT count(*) AS n FROM links").get()!.n).toBe(1);
        } finally { database.close(); }
        const response = await fetch(api.imageUrl(id, "./crow.svg", 0));
        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
        const archive = await fetch(api.exportUrl(id));
        expect(archive.status).toBe(200);
        const entries = zipEntries(new Uint8Array(await archive.arrayBuffer()));
        expect([...entries.keys()].sort()).toEqual(["notes/crow.svg", "notes/map.md"]);
        expect(entries.get("notes/map.md")).toEqual(new TextEncoder().encode(text));
        expect(entries.get("notes/crow.svg")).toEqual(bytes);
    } finally {
        globalThis.fetch = originalFetch;
        await closePage();
        if (dispose) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
