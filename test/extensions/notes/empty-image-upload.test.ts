import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";

const context = { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" } };

test("empty image requests abort staging without changing the file-backed store", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-empty-image-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    activate({ storage: { profile: root, machine: root }, onDispose: (fn: () => void | Promise<void>) => { dispose = fn; },
        requests: { handle: (name: string, fn: VeraExtensionRequestHandler) => handlers.set(name, fn) } } as never);
    activatePage({ storage: { profile: root, machine: root }, route: (name: string, fn: VeraAnnexRouteHandler) => routes.set(name, fn),
        host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload, context) } } as never);
    const call = async (route: string, body: string | Uint8Array | null, query = "") => {
        const url = new URL(`http://localhost/${route}${query}`);
        return await routes.get(route)!(new Request(url.href, { method: "POST", body }), url);
    };
    const json = (value: unknown) => JSON.stringify(value);
    try {
        const empty = await call("upload-start", json({ name: "empty.md", sourcePath: "empty.md", textSize: 0, images: [] }));
        const { uploadId } = await empty.json() as { uploadId: string };
        const finished = await call("upload-finish", json({ uploadId, text: "" }));
        expect(finished.status).toBe(200);
        const created = await finished.json() as { note: { id: string } };
        const stored = await handlers.get("read")!({ id: created.note.id }, context) as { title: string; text: string };
        expect(stored).toMatchObject({ title: "empty", text: "" });
        const db = new Database(join(root, "notes.db"), { readonly: true });
        try {
            const counts = () => ["documents", "revisions", "image_items", "links"].map(table => (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
            const before = counts();
            const beforeFiles = readdirSync(root).sort();
            for (const body of [null, new Uint8Array(0)]) {
                const start = await call("upload-start", json({ name: "map.md", sourcePath: "map.md", textSize: 13, images: [{ path: "a.png", name: "a.png", size: 0 }] }));
                expect(start.status).toBe(200);
                const id = (await start.json() as { uploadId: string }).uploadId;
                const response = await call("upload-image", body, `?${new URLSearchParams({ upload: id, path: "a.png" })}`);
                expect(response.status).toBe(400);
                expect(await response.json()).toEqual({ error: "That file is empty." });
                expect(counts()).toEqual(before);
                expect(readdirSync(root).sort()).toEqual(beforeFiles);
            }
        } finally { db.close(); }
    } finally {
        if (dispose) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
