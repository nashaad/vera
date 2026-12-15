import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import { LEGACY_PNG } from "./legacy-images.ts";
import { fakeNotesHost } from "./notes-process-fake.ts";

const pageContext = { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };

test("Notes HTTP upload stores a picked image and serves it back", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-upload-http-"));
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
        const note = await runtime.handle("create", { title: "Harbor", text: "" }, pageContext) as { id: string };
        const { path } = await api.uploadImage(note.id, new Blob([LEGACY_PNG], { type: "image/png" }));
        expect(path).toMatch(/^pasted-\d{8}-\d{6}\.png$/);
        const served = await fetch(api.imageUrl(note.id, path, 1));
        expect(served.status).toBe(200);
        expect(served.headers.get("content-type")).toBe("image/png");
        expect(new Uint8Array(await served.arrayBuffer())).toEqual(new Uint8Array(LEGACY_PNG));

        const refuse = async (body: RequestInit["body"], doc = note.id): Promise<{ status: number; error: string }> => {
            const response = await fetch(`${server.url.href}image-upload?doc=${doc}`, { method: "POST", body });
            return { status: response.status, error: (await response.json() as { error: string }).error };
        };
        expect(await refuse(new Uint8Array(0))).toEqual({ status: 400, error: "That image is empty." });
        expect(await refuse("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>")).toEqual({ status: 415, error: "SVG images cannot be inserted. Use PNG, JPEG, GIF or WebP." });
        expect(await refuse("just text")).toEqual({ status: 415, error: "Use a PNG, JPEG, GIF or WebP image." });
        expect(await refuse(new Uint8Array(1024 * 1024 + 1024).fill(0x89))).toEqual({ status: 413, error: "Notes request is too large." });
        expect((await refuse(LEGACY_PNG, "missing-note")).status).toBe(404);
    } finally {
        stopServer?.();
        await stopPage?.();
        stopHost?.();
        stopRuntime?.();
        rmSync(root, { recursive: true, force: true });
    }
});
