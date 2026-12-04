import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_NOTE_BYTES } from "../../../extensions/notes/limits.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import { includedExtensions } from "../../../src/extensions/included.ts";
import { startExtensionRegistry } from "../../../src/extensions/registry.ts";
import type { VeraAnnexPageApi, VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";

interface CreatedNote {
    readonly id: string;
}

async function withPage(run: (post: (name: string, body: JsonValue) => Promise<Response>, db: Database) => Promise<void>): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), "notes-create-page-"));
    const extension = includedExtensions().find(item => item.id === "vera.notes");
    if (extension === undefined) throw new Error("Notes extension missing");
    const registry = await startExtensionRegistry({
        extensions: [{ path: extension.path, enabled: true, config: {} }],
        storageRoots: { profile: root, machine: join(root, "machine") },
        requestCallsAvailable: true,
    });
    const profile = join(root, "extension-data", "vera.notes");
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let db: Database | undefined;
    let disposePage: (() => Promise<void>) | undefined;
    try {
        await registry.handlePageRequest("vera.notes", "notes", "list", { limit: 1 }, AbortSignal.timeout(30_000));
        const database = new Database(join(profile, "notes.db"), { readonly: true });
        db = database;
        disposePage = activatePage({
            storage: { profile, machine: root },
            route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
            host: {
                request: (name: string, payload: JsonValue, signal: AbortSignal) =>
                    registry.handlePageRequest("vera.notes", "notes", name, payload, signal),
            },
        } as unknown as VeraAnnexPageApi);
        await run(async (name, body) => {
            const url = new URL(`http://localhost/${name}`);
            return await routes.get(name)!(new Request(url.href, { method: "POST", body: JSON.stringify(body) }), url);
        }, database);
    } finally {
        await disposePage?.();
        db?.close();
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
}

for (const [label, text] of [
    ["exactly 1 MiB", "x".repeat(MAX_NOTE_BYTES)],
    ["escaped non-ASCII content", "é\"\\".repeat(200_100)],
] as const) {
    test(`@core page create stores ${label} once and reads it back`, async () => {
        expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(MAX_NOTE_BYTES);
        expect(JSON.stringify({ text }).length).toBeGreaterThan(1_000_000);
        await withPage(async (post, db) => {
            const response = await post("create", { title: label, text });
            const count = db.query<{ total: number }, [string]>("SELECT count(*) AS total FROM documents WHERE title = ?").get(label)!.total;
            expect({ status: response.status, count }).toEqual({ status: 200, count: 1 });
            const note = await response.json() as CreatedNote;
            expect(note).toEqual({ id: expect.stringMatching(/^note_/) });
            const read = await post("read", { id: note.id });
            expect(read.status).toBe(200);
            expect(await read.json()).toEqual({ rev: 1, title: label, text });
            expect(db.query<{ total: number }, [string]>("SELECT count(*) AS total FROM revisions WHERE doc = ?").get(note.id)!.total).toBe(1);
        });
    }, 30_000);

    test(`@core page rename stores the title of a note with ${label}`, async () => {
        await withPage(async (post, db) => {
            const created = await post("create", { title: label, text });
            expect(created.status).toBe(200);
            const { id } = await created.json() as CreatedNote;
            const title = `Renamed ${label}`;
            const response = await post("rename", { id, title });
            const stored = db.query<{ title: string; head_rev: number }, [string]>(
                "SELECT title, head_rev FROM documents WHERE id = ?",
            ).get(id);
            expect({ status: response.status, stored }).toEqual({ status: 200, stored: { title, head_rev: 1 } });
            expect(await response.json()).toEqual({});
            const read = await post("read", { id });
            expect(read.status).toBe(200);
            expect(await read.json()).toEqual({ rev: 1, title, text });
        });
    }, 30_000);
}

test("@core page create refuses text over 1 MiB without writing", async () => {
    await withPage(async (post, db) => {
        const response = await post("create", { title: "Too large", text: "x".repeat(MAX_NOTE_BYTES + 1) });
        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({ error: `note text exceeds the 1 MiB limit (${MAX_NOTE_BYTES} bytes)` });
        expect(db.query<{ total: number }, []>("SELECT count(*) AS total FROM documents").get()!.total).toBe(0);
        expect(db.query<{ total: number }, []>("SELECT count(*) AS total FROM revisions").get()!.total).toBe(0);
    });
}, 30_000);
