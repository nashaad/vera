import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activatePage } from "../../../extensions/notes-source/page-server.ts";
import { includedExtensions } from "../../../src/extensions/included.ts";
import { startExtensionRegistry } from "../../../src/extensions/registry.ts";
import type { VeraAnnexPageApi, VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";

test("@core source editor saves and records conflicts as the verified caller", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-source-"));
    const entries = includedExtensions().filter(item => item.id === "vera.notes" || item.id === "vera.notes-source");
    const registry = await startExtensionRegistry({
        extensions: entries.map(item => ({ path: item.path, enabled: true, config: {} })),
        storageRoots: { profile: root, machine: join(root, "machine") },
        requestCallsAvailable: true,
    });
    try {
        const signal = AbortSignal.timeout(10000);
        const note = await registry.handlePageRequest("vera.notes", "notes", "create", { title: "Crow", text: "Original\n" }, signal) as { id: string };
        const routes = new Map<string, VeraAnnexRouteHandler>();
        activatePage({
            route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
            host: {
                call: (extension: string, name: string, payload?: JsonValue) =>
                    registry.callAnnexRequest("vera.notes-source", extension, name, payload ?? null, signal),
            },
        } as unknown as VeraAnnexPageApi);
        const request = async (name: string, body: object) => {
            const url = new URL(`https://example.test/${name}`);
            const response = await routes.get(name)!(new Request(url.toString(), { method: "POST", body: JSON.stringify(body) }), url);
            expect(response.status).toBe(200);
            return await response.json();
        };
        expect(await request("read", { id: note.id })).toMatchObject({ rev: 1, text: "Original\n" });
        await registry.handlePageRequest("vera.notes", "notes", "save", { id: note.id, base_rev: 1, text: "Theirs\n" }, signal);
        const result = await request("save", { id: note.id, base_rev: 1, text: "Mine\n" }) as { conflicts: unknown[] };
        expect(result.conflicts.length).toBeGreaterThan(0);
        const cleanNote = await registry.handlePageRequest("vera.notes", "notes", "create", { title: "Map", text: "Chart\n" }, signal) as { id: string };
        await request("save", { id: cleanNote.id, base_rev: 1, text: "Treasure\n" });
        const database = new Database(join(root, "extension-data", "vera.notes", "notes.db"), { readonly: true });
        try {
            const conflicts = database.query("SELECT author, kept, mine FROM conflicts WHERE doc = ?").all(note.id);
            expect(conflicts).toEqual([expect.objectContaining({ author: "editor:vera.notes-source", kept: "Theirs", mine: "Mine" })]);
            expect(database.query("SELECT author FROM revisions WHERE doc = ? AND rev = 2").get(cleanNote.id)).toEqual({ author: "editor:vera.notes-source" });
        } finally {
            database.close();
        }
    } finally {
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
});
