import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { activate } from "../../../extensions/notes/extension.ts";
import { escapeWikiTitle } from "../../../extensions/notes/link-target.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";
import { fakeNotesHost, useFakeNotesProcess } from "./notes-process-fake.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";

test("normal saves attribute creates and text changes to authenticated origins", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-image-author-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    let stopRuntime: (() => void) | undefined;
    let stopHost: (() => void) | undefined;
    let restoreProcess: (() => void) | undefined;
    let dispose: (() => void | Promise<void>) | undefined;
    try {
        const runtime = openNotes(root);
        stopRuntime = () => runtime.dispose();
        const host = fakeNotesHost((name, payload, _signal, context) => runtime.handle(name as Parameters<typeof runtime.handle>[0], payload, context));
        stopHost = () => host.dispose();
        restoreProcess = useFakeNotesProcess(host);
        activate({ storage: { profile: root, machine: root }, onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
            requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
            tools: { register: () => {} } } as never);
        const signal = AbortSignal.timeout(10_000);
        const page = (name: string, payload: JsonValue) => handlers.get(name)!(payload, { signal, origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" } });
        const editor = (name: string, payload: JsonValue) => handlers.get(name)!(payload, { signal, origin: { kind: "annex-page-server" }, caller: "acme.editor" });
        const person = await page("create", { title: "Person", text: "person one", author: "spoofed" }) as { id: string };
        await editor("save", { id: person.id, base_rev: 1, text: "editor two", author: "spoofed" });
        const external = await editor("create", { title: "Editor", text: "editor one", author: "spoofed" }) as { id: string };
        await page("save", { id: external.id, base_rev: 1, text: "person two", author: "spoofed" });
        const db = new Database(join(root, "notes.db"), { readonly: true });
        try {
            const authors = (id: string) => db.query<{ author: string }, [string]>("SELECT author FROM revisions WHERE doc = ? ORDER BY rev").all(id).map(row => row.author);
            expect(authors(person.id)).toEqual(["person", "editor:acme.editor"]);
            expect(authors(external.id)).toEqual(["editor:acme.editor", "person"]);
        } finally { db.close(); }
    } finally {
        await dispose?.();
        restoreProcess?.();
        stopHost?.();
        stopRuntime?.();
        rmSync(root, { recursive: true, force: true });
    }
});

test("notes page routes forward to host handlers backed by SQLite", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-page-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let stopRuntime: (() => void) | undefined;
    let stopHost: (() => void) | undefined;
    let restoreProcess: (() => void) | undefined;
    let dispose: (() => void | Promise<void>) | undefined;
    let disposePage: (() => Promise<void>) | undefined;
    try {
        const runtime = openNotes(root);
        stopRuntime = () => runtime.dispose();
        const host = fakeNotesHost((name, payload, _signal, context) => runtime.handle(name as Parameters<typeof runtime.handle>[0], payload, context));
        stopHost = () => host.dispose();
        restoreProcess = useFakeNotesProcess(host);
        activate({
            storage: { profile: root, machine: root },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
            requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
            tools: { register: () => {} },
        } as never);
        disposePage = activatePage({
            storage: { profile: root, machine: root },
            route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
            host: { request: async (name: string, payload: JsonValue, signal: AbortSignal) => handlers.get(name)!(payload, {
                signal, origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
            }) },
        } as never);
        expect([...handlers.keys()].sort()).toEqual([
            "list", "read", "read-page", "find", "patch", "head", "changes", "save", "create", "rename", "delete", "trash",
            "history", "revision", "restore", "conflicts", "resolve",
            "resolve-link", "backlinks", "suggest-titles", "broken-links", "block-id", "restore-block",
            "image-lookup", "image-upload", "export-meta", "export-chunk", "export-close",
            "library", "discover", "endpoint", "view",
        ].sort());
        expect([...routes.keys()].sort()).toEqual([
            "list", "read", "head", "changes", "save", "view-preference", "create", "rename", "delete", "trash",
            "history", "revision", "restore", "conflicts", "resolve", "bundle", "editors", "editor-default", "note-width", "discovery-layout", "editor",
            "resolve-link", "backlinks", "suggest-titles", "broken-links", "block-id", "restore-block",
            "image", "image-upload",
            "library", "discover",
        ].sort());
        async function post(name: string, payload: JsonValue): Promise<any> {
            const request = new Request(`http://localhost/${name}`, { method: "POST", body: JSON.stringify(payload) });
            const response = await routes.get(name)!(request, new URL(request.url));
            if (!response.ok) throw new Error(`${name} ${JSON.stringify(payload)}: ${response.status} ${await response.text()}`);
            return response.json();
        }
        const created = await post("create", { title: "Chart", text: "one\n\ntwo\n" });
        expect(created).toEqual({ id: expect.stringMatching(/^note_/) });
        const id = created.id as string;
        expect(await post("read", { id })).toEqual({ rev: 1, title: "Chart", text: "one\n\ntwo\n" });
        const first = await post("save", { id, base_rev: 1, text: "ONE\n\ntwo\n" });
        expect(first).toEqual({
            rev: 2, merged: false, patch: null, conflicts: [], rejected_conflict_updates: [], broken_links: [], broken_links_total: 0,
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
            if (url.origin !== "http://localhost") return fetchBefore(request);
            const route = routes.get(url.pathname.slice(1));
            if (route === undefined) throw new Error("unknown notes route");
            return route(request, url);
        }) as typeof fetch;
        try {
            const api = new NotesApi("http://localhost/");
            const resolveLink = (target: string) => post("resolve-link", { target });
            const backlinks = (id: string) => post("backlinks", { id });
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

            for (const title of ["C#", "A]B", "A|B", "A\\B", "C#] | \\ chart"]) {
                const special = await post("create", { title, text: "treasure\n" });
                const escaped = escapeWikiTitle(title);
                const reference = await post("create", { title: `Reference ${title}`, text: `[[${escaped}]]\n` });
                expect(await resolveLink(escaped)).toMatchObject({ status: "resolved", id: special.id, title });
                expect((await backlinks(special.id)).backlinks.map((item: { id: string }) => item.id)).toEqual([reference.id]);
            }
            const numbered = await post("create", { title: "1", text: "number\n" });
            await post("create", { title: "Markdown link", text: "[[1]](http://x)\n" });
            expect((await backlinks(numbered.id)).backlinks).toEqual([]);

            const longText = "x".repeat(260);
            const longTarget = await post("create", { title: "Long", text: `${longText} ^long\n` });
            const longSource = await post("create", { title: "Long source", text: `${longText} [[Long#^long]] ^source\n` });
            expect(await resolveLink("Long#^long")).toMatchObject({ rev: 1, block_id: "long", text: `${longText} ^long` });
            const longBacklink = (await backlinks(longTarget.id)).backlinks.find((item: { id: string }) => item.id === longSource.id)!;
            expect(longBacklink).toMatchObject({ rev: 1, block_id: "source" });
            expect(longBacklink.text).toBe(`${longText} [[Long#^long]] ^source`.slice(0, 200));

            const target = await post("create", { title: "Lantern", text: "north\nstar\n" });
            const assigned = await api.blockId(target.id, 1, 0);
            expect(assigned.block_id).toMatch(/^[a-z0-9]{6}$/);
            expect(assigned.rev).toBe(2);
            expect((await post("history", { id: target.id })).revisions[0]).toMatchObject({ rev: 2, author: "person" });
            expect(assigned.patch).not.toBeNull();
            const link = `Lantern#^${assigned.block_id}`;
            const source = await post("create", { title: "Route", text: `Follow [[${link}]]\n` });
            const sourceSummary = (await post("list", { query: "Route" })).notes.find((note: { id: string }) => note.id === source.id);
            expect(sourceSummary).toBeDefined();
            expect(await resolveLink(link)).toEqual({
                status: "resolved", id: target.id, title: "Lantern", rev: 2, block_id: assigned.block_id, paragraph: 0,
                text: `north ^${assigned.block_id}`,
            });
            expect(await backlinks(target.id)).toEqual({
                backlinks: [{ id: source.id, title: "Route", rev: 1, block_id: null, paragraph: 0, text: `Follow [[${link}]]`, updated_at: sourceSummary.updatedAt, links: 1 }],
                next_cursor: null,
                total: 1,
            });
            await post("create", { title: "Lantern", text: "another\n" });
            expect(await resolveLink("Lantern")).toMatchObject({ status: "ambiguous", more: false, notes: [{ title: "Lantern", folder: "" }, { title: "Lantern", folder: "" }] });
            expect((await post("suggest-titles", { query: "lant" })).notes.map((note: { title: string }) => note.title)).toEqual(["Lantern", "Lantern"]);
            expect(await post("suggest-titles", { query: "x".repeat(300) })).toEqual({ notes: [] });
            expect((await resolveLink(link)).status).toBe("resolved");

            const broken = await api.save(target.id, 2, "star\n");
            expect(broken.broken_links).toEqual([{
                fromDoc: source.id, fromId: null, toDoc: target.id, toId: assigned.block_id,
            }]);
            expect(broken.broken_links_total).toBe(1);
            expect(await api.brokenLinks(target.id, null)).toEqual({ broken_links: broken.broken_links, next_cursor: null });
            expect(await resolveLink(link)).toEqual({
                status: "deleted", id: target.id, title: "Lantern", block_id: assigned.block_id, rev: 3,
            });
            const recovered = await api.restoreBlock(target.id, assigned.block_id, 3);
            expect(recovered.rev).toBe(4);
            expect((await post("history", { id: target.id })).revisions[0]).toMatchObject({ rev: 4, author: "person" });
            expect(recovered.patch).toEqual([{ from: 0, to: 0, insert: `north ^${assigned.block_id}\n\n` }]);
            expect(await api.brokenLinks(target.id, null)).toEqual({ broken_links: [], next_cursor: null });
            expect((await resolveLink(link)).status).toBe("resolved");
            await api.save(target.id, 4, "changed\nstar\n");
            const stale = new Request("http://localhost/block-id", {
                method: "POST", body: JSON.stringify({ id: target.id, base_rev: 4, paragraph: 0 }),
            });
            const staleResponse = await routes.get("block-id")!(stale, new URL(stale.url));
            expect(staleResponse.status).toBe(409);
            expect(await staleResponse.json()).toEqual({ error: "paragraph_changed", current_text: "changed\nstar\n" });
            const base = "Intro\nLaunch on Friday ^plan\nEnd\n";
            const head = "Intro\nLaunch on Monday ^plan\nEnd\n";
            const incoming = "Intro\nLaunch on Friday with toast ^plan\nEnd\n";
            const contested = await post("create", { title: "Conflict", text: base });
            await api.save(contested.id, 1, head);
            const saved = await api.save(contested.id, 1, incoming);
            expect(saved.rev).toBe(2);
            expect(saved.merged).toBe(true);
            expect(saved.conflicts).toHaveLength(1);
            const savedConflict = saved.conflicts[0]!;
            expect(Number.isSafeInteger(savedConflict.id)).toBe(true);
            expect(savedConflict.id).toBeGreaterThan(0);
            expect(savedConflict).toMatchObject({
                doc: contested.id, rev: 2, at: 1, blockId: "plan",
                kept: "Launch on Monday ^plan", base: "Launch on Friday ^plan",
                mine: "Launch on Friday with toast ^plan", suggested: "Launch on Monday with toast ^plan",
                author: "person", state: "open",
            });
            expect(saved.patch).not.toBeNull();
            expect(await api.read(contested.id)).toEqual({ rev: 2, title: "Conflict", text: head });
            const open = await post("conflicts", { id: contested.id, state: "open" });
            expect(open.conflicts).toEqual(saved.conflicts);
            expect(await post("resolve", { conflict: savedConflict.id, choice: "mine" })).toEqual({ rev: 3 });
            expect(await api.read(contested.id)).toEqual({ rev: 3, title: "Conflict", text: incoming });
            expect((await post("history", { id: contested.id })).revisions[0]).toMatchObject({ rev: 3, author: "person" });
        } finally {
            globalThis.fetch = fetchBefore;
        }
        expect(await post("rename", { id, title: "Map" })).toEqual({});
        expect((await post("read", { id })).title).toBe("Map");
        const other = await post("create", { title: "Other", text: "unique-treasure" });
        const page = await post("list", { limit: 1 });
        expect(page.notes).toHaveLength(1);
        expect(page.next_cursor).not.toBeNull();
        expect((await post("list", { limit: 1, cursor: page.next_cursor })).notes).toHaveLength(1);
        expect((await post("list", { query: "unique-treasure" })).notes.map((note: { id: string }) => note.id)).toEqual([other.id]);
        expect(await post("delete", { id })).toEqual({ deleted: true });
        expect(await post("delete", { id })).toEqual({ deleted: false });
        for (const [name, payload] of [["read", { id }], ["rename", { id, title: "Lost" }]] as const) {
            const missing = new Request(`http://localhost/${name}`, { method: "POST", body: JSON.stringify(payload) });
            const response = await routes.get(name)!(missing, new URL(missing.url));
            expect(response.status).toBe(404);
            expect(await response.json()).toEqual({ error: name === "read" ? "Notes request failed." : "note not found" });
        }
        const request = new Request("http://localhost/read");
        expect((await routes.get("read")!(request, new URL(request.url))).status).toBe(405);
        const database = new Database(join(root, "notes.db"), { readonly: true });
        try {
            const authors = database.query<{ author: string }, [string]>("SELECT author FROM revisions WHERE doc = ? ORDER BY rev").all(id);
            expect(authors.map((row) => row.author)).toEqual(["person", "person", "person"]);
        } finally {
            database.close();
        }
    } finally {
        await disposePage?.();
        if (dispose !== undefined) await dispose();
        restoreProcess?.();
        stopHost?.();
        stopRuntime?.();
        rmSync(root, { recursive: true, force: true });
    }
});
