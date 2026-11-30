import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { LINK_INDEX_EXPORT_MESSAGE } from "../../../extensions/notes/block-frontmatter.ts";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import type { ImportFiles } from "../../../extensions/notes/browser/import-files.ts";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";

const pageContext = { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };

function contents(bytes: Uint8Array): Map<string, Uint8Array> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    const count = view.getUint16(end + 10, true);
    let cursor = view.getUint32(end + 16, true);
    const result = new Map<string, Uint8Array>();
    for (let index = 0; index < count; index++) {
        expect(view.getUint32(cursor, true)).toBe(0x02014b50);
        const size = view.getUint32(cursor + 24, true);
        const nameLength = view.getUint16(cursor + 28, true);
        const extraLength = view.getUint16(cursor + 30, true);
        const commentLength = view.getUint16(cursor + 32, true);
        const local = view.getUint32(cursor + 42, true);
        const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        result.set(name, bytes.slice(start, start + size));
        cursor += 46 + nameLength + extraLength + commentLength;
    }
    return result;
}

async function png(color: string): Promise<Uint8Array> {
    return new Uint8Array(await sharp({ create: { width: 2, height: 2, channels: 4, background: color } }).png().toBuffer());
}

function files(text: string, images: readonly { path: string; name: string; data: Uint8Array }[]): ImportFiles {
    return {
        name: "map.md",
        sourcePath: "notes/map.md",
        text,
        textSize: new TextEncoder().encode(text).length,
        images: images.map(image => ({ path: image.path, file: new File([image.data], image.name) })),
    };
}

test("Notes HTTP upload, deduplication, safe image routes and ZIP export", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-images-http-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    activate({
        storage: { profile: root, machine: root },
        onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
    } as never);
    activatePage({
        storage: { profile: root, machine: root },
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload, pageContext) },
    } as never);
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const url = new URL(request.url);
            const route = routes.get(url.pathname.slice(1));
            return route === undefined ? new Response("not found", { status: 404 }) : route(request, url);
        },
    });
    try {
        const api = new NotesApi(server.url.href);
        const red = await png("red");
        const blue = await png("blue");
        const green = await png("green");
        const text = "\uFEFF# Map\r\n![Red](./red.png)\r\n![Blue](../images/blue%20sky.png)\r\n![Missing](no.png)\r\n";
        const source = files(text, [
            { path: "./red.png", name: "red.png", data: red },
            { path: "../images/blue%20sky.png", name: "blue sky.png", data: blue },
        ]);
        const created = await api.upload(source);
        const id = created.note.id;
        expect(await api.read(id)).toEqual({ rev: 1, title: "map", text });
        const database = new Database(join(root, "notes.db"), { readonly: true });
        try {
            const counts = () => ({
                items: database.query<{ n: number }, []>("SELECT count(*) AS n FROM image_items").get()!.n,
                links: database.query<{ n: number }, []>("SELECT count(*) AS n FROM links").get()!.n,
                revisions: database.query<{ n: number }, []>("SELECT count(*) AS n FROM revisions").get()!.n,
            });
            expect(counts()).toEqual({ items: 2, links: 2, revisions: 1 });
            const first = await fetch(api.imageUrl(id, "./red.png", 0));
            expect(first.status).toBe(200);
            expect(first.headers.get("content-type")).toBe("image/png");
            expect(new Uint8Array(await first.arrayBuffer())).toEqual(new Uint8Array(red));
            expect((await fetch(api.imageUrl(id, "no.png", 0))).status).toBe(404);
            expect((await fetch(api.imageUrl(id, "../../images/escape.png", 0))).status).toBe(404);
            const archive = await fetch(api.exportUrl(id));
            expect(archive.status).toBe(200);
            const entries = contents(new Uint8Array(await archive.arrayBuffer()));
            expect([...entries.keys()]).toEqual(["notes/map.md", "images/blue sky.png", "notes/red.png"]);
            expect(entries.get("notes/map.md")).toEqual(new TextEncoder().encode(text));
            expect(entries.get("images/blue sky.png")).toEqual(blue);
            expect(entries.get("notes/red.png")).toEqual(red);

            const unchanged = await api.upload(source, { doc: id, baseRev: 1 });
            expect(unchanged.result?.rev).toBe(1);
            expect(counts()).toEqual({ items: 2, links: 2, revisions: 1 });
            const changed = await api.upload(files(text, [
                { path: "./red.png", name: "red.png", data: green },
                { path: "../images/blue%20sky.png", name: "blue sky.png", data: blue },
            ]), { doc: id, baseRev: 1 });
            expect(changed.result?.rev).toBe(1);
            expect(counts()).toEqual({ items: 3, links: 2, revisions: 1 });
            const reverted = await api.upload(source, { doc: id, baseRev: 1 });
            expect(reverted.result?.rev).toBe(1);
            expect(counts()).toEqual({ items: 3, links: 2, revisions: 1 });

            const before = readdirSync(join(root, "images")).sort();
            const invalid = files("![bad](bad.png)", [{ path: "bad.png", name: "bad.png", data: new TextEncoder().encode("not an image") }]);
            await expect(api.upload(invalid)).rejects.toThrow();
            expect(readdirSync(join(root, "images")).sort()).toEqual(before);
            const oversized = files("![bad](bad.png)", [{ path: "bad.png", name: "bad.png", data: new Uint8Array(10 * 1024 * 1024 + 1) }]);
            await expect(api.upload(oversized)).rejects.toThrow("10 MiB");
            const tooMuchText = files("a".repeat(1024 * 1024 + 1), []);
            await expect(api.upload(tooMuchText)).rejects.toThrow("1 MiB");
            expect(counts()).toEqual({ items: 3, links: 2, revisions: 1 });
        } finally {
            database.close();
        }

        const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><script>throw 1</script></svg>');
        const svgNote = await api.upload(files("![svg](icon.svg)", [{ path: "icon.svg", name: "icon.svg", data: svg }]));
        const response = await fetch(api.imageUrl(svgNote.note.id, "icon.svg", 0));
        expect(response.headers.get("content-type")).toBe("image/svg+xml");
        expect(response.headers.get("content-security-policy")).toContain("sandbox");
        expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");

        const large = new Uint8Array(10 * 1024 * 1024);
        large.set(red);
        const largeNote = await api.upload(files("![large](large.png)", [{ path: "large.png", name: "large.png", data: large }]));
        const largeResponse = await fetch(api.imageUrl(largeNote.note.id, "large.png", 0));
        expect(largeResponse.status).toBe(200);
        expect((await largeResponse.arrayBuffer()).byteLength).toBe(10 * 1024 * 1024);
    } finally {
        server.stop(true);
        if (dispose !== undefined) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
}, 30_000);

test("Notes upload and ZIP expose imported deleted IDs without restore", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-block-http-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    activate({ storage: { profile: root, machine: root }, onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) } } as never);
    activatePage({ storage: { profile: root, machine: root }, route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload, pageContext) } } as never);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        const url = new URL(request.url);
        return routes.get(url.pathname.slice(1))?.(request, url) ?? new Response(null, { status: 404 });
    } });
    try {
        const api = new NotesApi(server.url.href);
        const source = await handlers.get("create")!({ title: "Source", text: "[[Incoming#^old]] [[Incoming#^gone]]" }, pageContext) as { id: string };
        const text = '\uFEFF---\r\ncustom:  yes\r\nvera-block-aliases: ["old = kept"]\r\nvera-deleted-blocks: ["gone rev 12"]\r\n---\r\nBody ^kept\r\n';
        const created = await api.upload({ ...files(text, []), name: "Incoming.md", sourcePath: "Incoming.md" });
        expect(created.warnings).toBeUndefined();
        const id = created.note.id;
        const stored = '\uFEFF---\r\ncustom:  yes\r\n---\r\nBody ^kept\r\n';
        expect((await api.read(id)).text).toBe(stored);
        expect(await api.resolveLink("Incoming#^gone")).toMatchObject({ status: "deleted", rev: null, block_id: "gone" });
        await expect(api.restoreBlock(id, "gone")).rejects.toThrow();
        const response = await fetch(api.exportUrl(id));
        expect(response.status).toBe(200);
        const zip = contents(new Uint8Array(await response.arrayBuffer()));
        expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(zip.get("Incoming.md"))).toBe(text.replace("gone rev 12", "gone"));
        const database = new Database(join(root, "notes.db"));
        try {
            database.exec("UPDATE note_index_state SET phase = 'incomplete', failed = 1");
            const pending = await fetch(api.exportUrl(id));
            expect(pending.status).toBe(400);
            expect(await pending.json()).toEqual({ error: LINK_INDEX_EXPORT_MESSAGE });
            await expect(api.checkExport(id)).rejects.toThrow(LINK_INDEX_EXPORT_MESSAGE);
            const unaffected = await fetch(api.exportUrl(source.id));
            expect(unaffected.status).toBe(200);
            await unaffected.arrayBuffer();
        } finally {
            database.exec("UPDATE note_index_state SET phase = 'done', failed = 0");
            database.close();
        }
        const invalid = '---\nvera-deleted-blocks: invalid\n---\nBody\n';
        const warned = await api.upload({ ...files(invalid, []), name: "Warning.md", sourcePath: "Warning.md" });
        expect(warned.warnings?.join()).toContain("vera-deleted-blocks");
        expect((await api.read(warned.note.id)).text).toBe(invalid);
    } finally {
        server.stop(true);
        if (dispose) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("export keeps its starting images across an image-only upload", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-export-snapshot-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    activate({ storage: { profile: root, machine: root }, onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) } } as never);
    activatePage({ storage: { profile: root, machine: root }, route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload, pageContext) } } as never);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        const url = new URL(request.url);
        return routes.get(url.pathname.slice(1))?.(request, url) ?? new Response(null, { status: 404 });
    } });
    try {
        const api = new NotesApi(server.url.href);
        const red = await png("red");
        const blue = await png("blue");
        const source = (data: Uint8Array) => files("![map](red.png)", [{ path: "red.png", name: "red.png", data }]);
        const created = await api.upload(source(red));
        const request = new Request(api.exportUrl(created.note.id));
        const response = await routes.get("export")!(request, new URL(request.url));
        const changed = await api.upload(source(blue), { doc: created.note.id, baseRev: 1 });
        expect(changed.result?.rev).toBe(1);
        const oldEntries = contents(new Uint8Array(await response.arrayBuffer()));
        expect(oldEntries.get("notes/red.png")).toEqual(red);
        const current = await fetch(api.exportUrl(created.note.id));
        expect(contents(new Uint8Array(await current.arrayBuffer())).get("notes/red.png")).toEqual(blue);
    } finally {
        server.stop(true);
        if (dispose) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
