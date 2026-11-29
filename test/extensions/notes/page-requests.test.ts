import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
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
        expect([...handlers.keys()].sort()).toEqual([
            "list", "read", "save", "create", "rename", "delete",
            "history", "revision", "restore", "conflicts", "resolve",
        ].sort());
        expect([...routes.keys()].sort()).toEqual([...handlers.keys(), "bundle"].sort());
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
        expect(first).toEqual({
            rev: 2, merged: false, patch: null, conflicts: [],
            ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        });
        const merged = await post("save", { id, base_rev: 1, text: "one\n\nTWO\n" });
        expect(merged.rev).toBe(3);
        expect(merged.merged).toBe(true);
        expect(merged.patch.length).toBeGreaterThan(0);
        expect(merged.conflicts).toEqual([]);
        expect(await post("read", { id })).toEqual({ rev: 3, title: "Chart", text: "ONE\n\nTWO\n" });

        const fetchBefore = globalThis.fetch;
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
            const url = new URL(request.url);
            const route = routes.get(url.pathname.slice(1));
            if (route === undefined) throw new Error("unknown notes route");
            return route(request, url);
        }) as typeof fetch;
        try {
            const api = new NotesApi("http://localhost/");
            const copied = await post("create", { title: "Copy", text: "one\ntwo\n" });
            await api.save(copied.id, 1, "one ^id\ntwo\n");
            const stripped = await api.save(copied.id, 1, "one\ntwo ^id\n");
            expect(stripped).toMatchObject({
                rev: 2, merged: true, conflicts: [],
                ids: { aliases: [], deletedIds: [], strippedIds: ["id"], duplicates: [] },
            });
            expect(stripped.patch).not.toBeNull();
            expect(await api.read(copied.id)).toEqual({ rev: 2, title: "Copy", text: "one ^id\ntwo\n" });

            const joined = await post("create", { title: "Join", text: "Launch\nOther\n" });
            await api.save(joined.id, 1, "Launch ^head\nOther\n");
            const alias = await api.save(joined.id, 1, "Launch ^mine\nOther changed\n");
            expect(alias.ids).toEqual({
                aliases: [{ id: "mine", target: "head" }], deletedIds: [], strippedIds: [], duplicates: [],
            });
            const deleted = await api.save(joined.id, 3, "Other changed\n");
            expect(deleted.ids).toEqual({ aliases: [], deletedIds: ["head"], strippedIds: [], duplicates: [] });

            const imported = await post("create", { title: "Import", text: "One ^x\nTwo ^x\nThree\n" });
            const duplicates = await api.save(imported.id, 1, "One ^x\nTwo ^x\nChanged\n");
            expect(duplicates.ids).toEqual({ aliases: [], deletedIds: [], strippedIds: [], duplicates: ["x"] });
        } finally {
            globalThis.fetch = fetchBefore;
        }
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
