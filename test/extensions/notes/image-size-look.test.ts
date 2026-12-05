import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import { seedLegacyImages } from "./legacy-images.ts";
import { fakeNotesHost } from "./notes-process-fake.ts";

test("@core sized Markdown and wiki images retain one file-backed link", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-image-size-"));
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let stopRuntime: (() => void) | undefined;
    let stopHost: (() => void) | undefined;
    let closePage: (() => Promise<void>) | undefined;
    let stopServer: (() => void) | undefined;
    try {
        const runtime = openNotes(root);
        stopRuntime = () => runtime.dispose();
        const context = { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };
        const host = fakeNotesHost((name, payload, _signal, caller) => runtime.handle(name as Parameters<typeof runtime.handle>[0], payload, caller));
        stopHost = () => host.dispose();
        closePage = activatePage({ storage: { profile: root, machine: root },
            route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler), host } as never);
        const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
            const url = new URL(request.url);
            return routes.get(url.pathname.slice(1))?.(request, url) ?? new Response(null, { status: 404 });
        } });
        stopServer = () => { server.stop(true); };
        const text = "\uFEFF# Crow\r\n![map|300](./crow.svg)\r\n![map|300x200](./crow.svg)\r\n![[./crow.svg|400]]\r\n";
        const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
        const api = new NotesApi(server.url.href);
        const { id } = await runtime.handle("create", { title: "map", text }, context) as { id: string };
        seedLegacyImages(root, id, [{ id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV", bytes, mime: "image/svg+xml", paths: ["./crow.svg"] }], "notes/map.md");
        expect((await api.read(id)).text).toBe(text);
        const database = new Database(join(root, "notes.db"), { readonly: true });
        try {
            expect(database.query<{ n: number }, []>("SELECT count(*) AS n FROM image_items").get()!.n).toBe(1);
            expect(database.query<{ n: number }, []>("SELECT count(*) AS n FROM links").get()!.n).toBe(1);
        } finally { database.close(); }
        const response = await fetch(api.imageUrl(id, "./crow.svg", 0));
        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
        expect(response.headers.get("content-type")).toBe("image/svg+xml");
        expect(response.headers.get("content-security-policy")).toContain("sandbox");
        expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
        let rev = 1;
        for (const syntax of ["![map|300](./crow.svg)", "![map|300x200](./crow.svg)", "![[./crow.svg|400]]"]) {
            await api.save(id, rev++, "# Crow\nNo image");
            expect((await fetch(api.imageUrl(id, "./crow.svg", 0))).status).toBe(404);
            const next = `# Crow\n${syntax}`;
            await api.save(id, rev++, next);
            expect((await api.read(id)).text).toBe(next);
            expect((await fetch(api.imageUrl(id, "./crow.svg", 0))).status).toBe(200);
        }
    } finally {
        stopServer?.();
        await closePage?.();
        stopHost?.();
        stopRuntime?.();
        rmSync(root, { recursive: true, force: true });
    }
});
