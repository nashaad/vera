import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import { LEGACY_PNG, seedLegacyImages } from "./legacy-images.ts";
import { fakeNotesHost } from "./notes-process-fake.ts";

const pageContext = { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };
const png = LEGACY_PNG;

test("Notes HTTP reads legacy images and keeps their text through save and restore", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-images-http-"));
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let stopRuntime: (() => void) | undefined;
    let stopHost: (() => void) | undefined;
    let stopPage: (() => Promise<void>) | undefined;
    let stopServer: (() => void) | undefined;
    try {
        const runtime = openNotes(root);
        stopRuntime = () => runtime.dispose();
        const host = fakeNotesHost((name, payload, _signal, context) => runtime.handle(name as Parameters<typeof runtime.handle>[0], payload, context));
        stopHost = () => host.dispose();
        stopPage = activatePage({ storage: { profile: root, machine: root }, route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
            host } as never);
        const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
            const url = new URL(request.url);
            return routes.get(url.pathname.slice(1))?.(request, url) ?? new Response(null, { status: 404 });
        } });
        stopServer = () => { server.stop(true); };
        const api = new NotesApi(server.url.href);
        const text = "\uFEFF# Map\r\n![Chart](./map.png)\r\n![Missing](no.png)\r\n";
        const note = await runtime.handle("create", { title: "Map", text }, pageContext) as { id: string };
        seedLegacyImages(root, note.id, [{ id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV", bytes: png, mime: "image/png", paths: ["./map.png"] }], "notes/map.md");
        expect(await api.read(note.id)).toEqual({ rev: 1, title: "Map", text });
        const image = await fetch(api.imageUrl(note.id, "./map.png", 0));
        expect(image.status).toBe(200);
        expect(image.headers.get("content-type")).toBe("image/png");
        expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array(png));
        expect((await fetch(api.imageUrl(note.id, "no.png", 0))).status).toBe(404);
        expect((await fetch(api.imageUrl(note.id, "../../images/escape.png", 0))).status).toBe(404);
        await api.save(note.id, 1, "empty");
        expect((await fetch(api.imageUrl(note.id, "./map.png", 0))).status).toBe(404);
        await runtime.handle("restore", { id: note.id, rev: 1 }, pageContext);
        expect(await api.read(note.id)).toEqual({ rev: 3, title: "Map", text });
        const restored = await fetch(api.imageUrl(note.id, "./map.png", 0));
        expect(restored.status).toBe(200);
        expect(new Uint8Array(await restored.arrayBuffer())).toEqual(new Uint8Array(png));
        const large = new Uint8Array(10 * 1024 * 1024);
        large.set(png);
        const largeNote = await runtime.handle("create", { title: "Large", text: "![large](large.png)" }, pageContext) as { id: string };
        seedLegacyImages(root, largeNote.id, [{ id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAW", bytes: large, mime: "image/png", paths: ["large.png"] }]);
        const largeResponse = await fetch(api.imageUrl(largeNote.id, "large.png", 0));
        expect(largeResponse.status).toBe(200);
        expect((await largeResponse.arrayBuffer()).byteLength).toBe(large.length);
    } finally {
        stopServer?.();
        await stopPage?.();
        stopHost?.();
        stopRuntime?.();
        rmSync(root, { recursive: true, force: true });
    }
}, 30_000);
