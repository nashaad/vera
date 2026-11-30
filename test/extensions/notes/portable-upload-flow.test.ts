import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { prepareImport } from "../../../extensions/notes/browser/import-files.ts";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";

function file(path: string, content: string | Uint8Array): File {
    const result = new File([content], path.split("/").at(-1)!);
    Object.defineProperty(result, "webkitRelativePath", { value: path });
    return result;
}

test("full Notes upload rejects portable collisions before storing a note", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-portable-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    activate({ storage: { profile: root, machine: root }, onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) } } as never);
    activatePage({ storage: { profile: root, machine: root }, route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload, { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" } }) } } as never);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        const url = new URL(request.url);
        return routes.get(url.pathname.slice(1))?.(request, url) ?? new Response("not found", { status: 404 });
    } });
    try {
        const api = new NotesApi(server.url.href);
        const png = new Uint8Array(await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } }).png().toBuffer());
        for (const [a, b] of [["A.png", "a.png"], ["é.png", "e\u0301.png"], ["a.png", "a.png/b.png"]] as const) {
            const text = `![a](${a}) ![b](${b})`;
            const images = [a, b].map(path => ({ path, file: file(`root/notes/${path}`, png) }));
            const markdown = file("root/notes/map.md", text);
            await expect(prepareImport(markdown, [markdown, ...images.map(image => image.file)], true)).rejects.toThrow("duplicate upload path");
            await expect(api.upload({ name: "map.md", sourcePath: "notes/map.md", text, textSize: new TextEncoder().encode(text).length, images })).rejects.toThrow("duplicate upload path");
        }
        const text = "![a](../art/a.png) ![b](../art/./a.png)";
        const markdown = file("root/notes/map.md", text);
        const image = file("root/art/a.png", png);
        const imported = await prepareImport(markdown, [markdown, image], true);
        const result = await api.upload(imported);
        const archive = await fetch(api.exportUrl(result.note.id));
        expect(archive.status).toBe(200);
        expect((await archive.arrayBuffer()).byteLength).toBeGreaterThan(0);
    } finally {
        server.stop(true);
        if (dispose) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
