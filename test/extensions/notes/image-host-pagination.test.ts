import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MAX_IMAGE_PATH_BYTES, MAX_NOTE_LINKED_PATHS } from "../../../extensions/notes/limits.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import { LEGACY_PNG, seedLegacyImages } from "./legacy-images.ts";
import { fakeNotesHost } from "./notes-process-fake.ts";

const pageContext = { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };

for (const fixture of [
    { name: "more than the linked-path limit", paths: Array.from({ length: MAX_NOTE_LINKED_PATHS + 1 }, (_, n) => `image-${n}.png`), title: "Crow", sourcePath: undefined },
    { name: "an overlong linked path", paths: ["x".repeat(MAX_IMAGE_PATH_BYTES + 1)], title: "Crow", sourcePath: undefined },
    { name: "a title that is not a portable filename", paths: ["map.png"], title: "C: Notes", sourcePath: undefined },
    { name: "an overlong legacy source path", paths: ["map.png"], title: "Crow", sourcePath: `${"x".repeat(MAX_IMAGE_PATH_BYTES + 1)}.md` },
]) {
    test(`@core reads a note with ${fixture.name}`, async () => {
        const root = mkdtempSync(join(tmpdir(), "notes-pages-"));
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
            const text = "Crow's chart";
            const note = await runtime.handle("create", { title: fixture.title, text }, pageContext) as { id: string };
            seedLegacyImages(root, note.id, [{ id: "img_01ARZ3NDEKTSV4RRFFQ69G5FAV", bytes: LEGACY_PNG, mime: "image/png", paths: fixture.paths }], fixture.sourcePath);
            const readUrl = new URL("http://localhost/read");
            const read = await routes.get("read")!(new Request(readUrl.href, { method: "POST", body: JSON.stringify({ id: note.id }) }), readUrl);
            expect(read.status).toBe(200);
            expect(await read.json()).toEqual({ rev: 1, title: fixture.title, text });
            const imageUrl = new URL(`http://localhost/image?${new URLSearchParams({ doc: note.id, path: fixture.paths[0]! })}`);
            const image = await routes.get("image")!(new Request(imageUrl.href), imageUrl);
            expect(image.status).toBe(200);
            expect(Buffer.from(await image.arrayBuffer())).toEqual(LEGACY_PNG);
        } finally {
            await disposePage?.();
            disposeHost?.();
            disposeRuntime?.();
            rmSync(root, { recursive: true, force: true });
        }
    });
}
