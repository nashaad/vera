import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";

const pageContext = { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };

test("renaming a note without an imported source leaves its image export valid", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-rename-images-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    activate({
        storage: { profile: root },
        onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
    } as never);
    activatePage({
        storage: { profile: root },
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload, pageContext) },
    } as never);
    try {
        const created = await handlers.get("create")!({ title: "Map", text: "![map](assets/map.png)" }, pageContext) as { id: string };
        const item = "img_01ARZ3NDEKTSV4RRFFQ69G5FAV";
        const database = new Database(join(root, "notes.db"));
        try {
            database.query("INSERT INTO image_items (id, doc, hash, mime, size) VALUES (?, ?, ?, ?, ?)")
                .run(item, created.id, "f".repeat(64), "image/png", 3);
            database.query("INSERT INTO links (doc, path, item) VALUES (?, ?, ?)")
                .run(created.id, "assets/map.png", item);
        } finally {
            database.close();
        }
        mkdirSync(join(root, "images"), { recursive: true });
        writeFileSync(join(root, "images", item), "png");
        await handlers.get("rename")!({ id: created.id, title: "assets" }, pageContext);
        const url = new URL(`http://localhost/export?doc=${encodeURIComponent(created.id)}`);
        const response = await routes.get("export")!(new Request(url.toString()), url);
        expect(response.status).toBe(200);
        const zip = Buffer.from(await response.arrayBuffer());
        expect(zip.subarray(0, 4).toString("hex")).toBe("504b0304");
        expect(zip.includes(Buffer.from("assets.md"))).toBe(true);
        expect(zip.includes(Buffer.from("assets/map.png"))).toBe(true);
    } finally {
        await dispose?.();
        rmSync(root, { recursive: true, force: true });
    }
});
