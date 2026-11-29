import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";

test("notes page routes forward to host handlers backed by SQLite", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-page-"));
    const handlers = new Map<string, (payload: JsonValue) => JsonValue | Promise<JsonValue>>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    try {
        activate({
            storage: { profile: root, machine: root },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
            requests: { handle: (name: string, handler: (payload: JsonValue) => JsonValue | Promise<JsonValue>) => handlers.set(name, handler) },
        } as never);
        activatePage({
            route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
            host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload) },
        } as never);
        async function post(name: string, payload: JsonValue): Promise<any> {
            const request = new Request(`http://localhost/${name}`, { method: "POST", body: JSON.stringify(payload) });
            const response = await routes.get(name)!(request, new URL(request.url));
            expect(response.status).toBe(200);
            return response.json();
        }
        const created = await post("create", { title: "Chart", text: "one\n\ntwo\n" });
        expect(created.headRev).toBe(1);
        const id = created.id as string;
        expect(await post("read", { id })).toEqual({ rev: 1, title: "Chart", text: "one\n\ntwo\n" });
        const first = await post("save", { id, base_rev: 1, text: "ONE\n\ntwo\n" });
        expect(first).toEqual({ rev: 2, merged: false, patch: null, conflicts: [] });
        const merged = await post("save", { id, base_rev: 1, text: "one\n\nTWO\n" });
        expect(merged.rev).toBe(3);
        expect(merged.merged).toBe(true);
        expect(merged.patch.length).toBeGreaterThan(0);
        expect(merged.conflicts).toEqual([]);
        expect(await post("read", { id })).toEqual({ rev: 3, title: "Chart", text: "ONE\n\nTWO\n" });
        const renamed = await post("rename", { id, title: "Map" });
        expect(renamed.id).toBe(id);
        expect(renamed.title).toBe("Map");
        await post("create", { title: "Other", text: "treasure" });
        const page = await post("list", { limit: 1 });
        expect(page.notes).toHaveLength(1);
        expect(page.next_cursor).not.toBeNull();
        expect((await post("list", { limit: 1, cursor: page.next_cursor })).notes).toHaveLength(1);
        expect((await post("list", { query: "treasure" })).notes).toHaveLength(1);
        expect(await post("delete", { id })).toEqual({ deleted: true });
        expect(await post("delete", { id })).toEqual({ deleted: false });
        for (const [name, payload] of [["read", { id }], ["rename", { id, title: "Lost" }]] as const) {
            const missing = new Request(`http://localhost/${name}`, { method: "POST", body: JSON.stringify(payload) });
            const response = await routes.get(name)!(missing, new URL(missing.url));
            expect(response.status).toBe(500);
            expect(await response.json()).toEqual({ error: "note not found" });
        }
        const request = new Request("http://localhost/read");
        expect((await routes.get("read")!(request, new URL(request.url))).status).toBe(405);
        const database = new Database(join(root, "notes.db"), { readonly: true });
        try {
            const authors = database.query<{ author: string }, [string]>("SELECT author FROM revisions WHERE doc = ? ORDER BY rev").all(id);
            expect(authors.map((row) => row.author)).toEqual(["user", "user", "user"]);
        } finally {
            database.close();
        }
    } finally {
        if (dispose !== undefined) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
