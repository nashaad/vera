import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import { LEGACY_PNG, seedLegacyImages } from "./legacy-images.ts";
import { fakeNotesHost } from "./notes-process-fake.ts";

const pageContext = { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };

test("@core renaming a note without an imported source preserves its text and image", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-rename-images-"));
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let disposeRuntime: (() => void) | undefined;
    let disposeHost: (() => void) | undefined;
    let disposePage: (() => Promise<void>) | undefined;
    try {
        const runtime = openNotes(root);
        disposeRuntime = () => runtime.dispose();
        const host = fakeNotesHost((name, payload, _signal, context) => runtime.handle(name as Parameters<typeof runtime.handle>[0], payload, context));
        disposeHost = () => host.dispose();
        disposePage = activatePage({ storage: { profile: root, machine: root }, host,
            route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler) } as never);
        const text = "![map](assets/map.png)";
        const created = await runtime.handle("create", { title: "Map", text }, pageContext) as { id: string };
        seedLegacyImages(root, created.id, [{ id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV", bytes: LEGACY_PNG, mime: "image/png", paths: ["assets/map.png"] }]);
        const post = async (name: string, body: unknown) => {
            const url = new URL(`http://localhost/${name}`);
            return await routes.get(name)!(new Request(url.href, { method: "POST", body: JSON.stringify(body) }), url);
        };
        expect(await (await post("read", { id: created.id })).json()).toEqual({ rev: 1, title: "Map", text });
        expect((await post("rename", { id: created.id, title: "assets" })).status).toBe(200);
        const read = await post("read", { id: created.id });
        expect(read.status).toBe(200);
        expect(await read.json()).toEqual({ rev: 1, title: "assets", text });
        const url = new URL(`http://localhost/image?${new URLSearchParams({ doc: created.id, path: "assets/map.png" })}`);
        const image = await routes.get("image")!(new Request(url.href), url);
        expect(image.status).toBe(200);
        expect(image.headers.get("content-type")).toBe("image/png");
        expect(Buffer.from(await image.arrayBuffer())).toEqual(LEGACY_PNG);
    } finally {
        await disposePage?.();
        disposeHost?.();
        disposeRuntime?.();
        rmSync(root, { recursive: true, force: true });
    }
});
