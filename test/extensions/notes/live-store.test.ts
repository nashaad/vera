import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NoteNotFoundError, NotesStore } from "../../../extensions/notes/store.ts";
import { readLiveChanges } from "../../../extensions/notes/live.ts";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";

function withStore(run: (store: NotesStore) => void): void {
    const root = mkdtempSync(join(tmpdir(), "notes-live-"));
    const store = NotesStore.open(join(root, "notes.db"));
    try { run(store); } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}

test("head and changes routes forward to the real store", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-live-routes-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void) | undefined;
    try {
        activate({ storage: { profile: root }, onDispose: (fn: () => void) => { dispose = fn; },
            requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
            tools: { register: () => {} } } as never);
        activatePage({ route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
            host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload, { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" } }) } } as never);
        const post = async (name: string, payload: JsonValue) => {
            const request = new Request(`http://localhost/${name}`, { method: "POST", body: JSON.stringify(payload) });
            const response = await routes.get(name)!(request, new URL(request.url));
            expect(response.status).toBe(200);
            return response.json() as Promise<any>;
        };
        const note = await post("create", { title: "Map", text: "old" });
        await post("save", { id: note.id, base_rev: 1, text: "new" });
        expect(await post("head", { id: note.id })).toEqual({ rev: 2, title: "Map", image_version: 0, conflict_version: "0" });
        await post("rename", { id: note.id, title: "New map" });
        expect(await post("head", { id: note.id })).toEqual({ rev: 2, title: "New map", image_version: 0, conflict_version: "0" });
        expect(await post("changes", { id: note.id, from: 1 })).toEqual({ rev: 2, text: "new", revisions: [{ rev: 2, author: "person" }], marks: [{ start: 0, end: 3, author: "person", rev: 2 }] });
    } finally {
        dispose?.();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core head reads lightweight metadata, not note text", () => withStore((store) => {
    const note = store.create({ title: "Large", text: "crow".repeat(200_000), author: "person" });
    const database = (store as unknown as { database: Database }).database;
    const query = database.query.bind(database);
    const statements: string[] = [];
    database.query = ((sql: string) => {
        statements.push(sql);
        return query(sql);
    }) as typeof database.query;
    expect(store.headState(note.id)).toEqual({ rev: 1, title: "Large", image_version: 0, conflict_version: "0" });
    expect(statements).toHaveLength(1);
    expect(statements[0]).not.toContain("text");
}));

test("live changes attribute separate and overlapping lines at head offsets", () => withStore((store) => {
    const original = "🦜 crow\n\ntreasure\n\n" + "unchanged\n".repeat(20);
    const note = store.create({ title: "Map", text: original, author: "person" });
    const first = original.replace("crow", "raven");
    store.save({ id: note.id, baseRev: 1, text: first, author: "agent:a" });
    const second = first.replace("treasure", "gold");
    store.save({ id: note.id, baseRev: 2, text: second, author: "editor:b" });
    const third = second.replace("raven", "parrot");
    store.save({ id: note.id, baseRev: 3, text: third, author: "agent:c" });
    expect(store.head(note.id)).toBe(4);
    const result = store.changes(note.id, 1);
    expect(result.revisions).toEqual([{ author: "agent:c", rev: 4 }, { author: "editor:b", rev: 3 }, { author: "agent:a", rev: 2 }]);
    expect(result.marks).toEqual([
        { start: 0, end: "🦜 parrot\n".length, author: "agent:c", rev: 4 },
        { start: "🦜 parrot\n\n".length, end: "🦜 parrot\n\ngold\n".length, author: "editor:b", rev: 3 },
    ]);
    expect("patch" in result).toBe(true);
    if ("patch" in result) {
        let text = original;
        for (const change of [...result.patch].reverse()) text = text.slice(0, change.from) + change.insert + text.slice(change.to);
        expect(text).toBe(third);
    }
}));

test("live changes use text when patch is larger and validate revisions", () => withStore((store) => {
    const note = store.create({ title: "Map", text: "a", author: "person" });
    store.save({ id: note.id, baseRev: 1, text: "b", author: "agent:a" });
    expect(store.changes(note.id, 1)).toEqual({ rev: 2, text: "b", revisions: [{ rev: 2, author: "agent:a" }], marks: [{ start: 0, end: 1, author: "agent:a", rev: 2 }] });
    expect(() => store.changes(note.id, 0)).toThrow();
    expect(() => store.changes(note.id, 3)).toThrow();
    expect(() => store.head("missing")).toThrow(NoteNotFoundError);
}));

test("@core live changes keep a coherent read snapshot during a concurrent save", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-live-race-"));
    const path = join(root, "notes.db");
    const writer = NotesStore.open(path);
    const reader = new Database(path);
    try {
        const note = writer.create({ title: "Map", text: "before\n", author: "person" });
        writer.save({ id: note.id, baseRev: 1, text: "agent edit\n", author: "agent:first" });
        const query = reader.query.bind(reader);
        let wrote = false;
        reader.query = ((sql: string) => {
            if (!wrote && sql.includes("SELECT rev, author FROM revisions")) {
                wrote = true;
                writer.save({ id: note.id, baseRev: 2, text: "later edit\n", author: "agent:second" });
            }
            return query(sql);
        }) as typeof reader.query;
        const result = readLiveChanges(reader, note.id, 1);
        expect(wrote).toBe(true);
        expect(result.rev).toBe(2);
        expect(result.revisions).toEqual([{ author: "agent:first", rev: 2 }]);
        expect(result.marks).toEqual([{ start: 0, end: 11, author: "agent:first", rev: 2 }]);
        expect(writer.head(note.id)).toBe(3);
        expect(writer.changes(note.id, 2).revisions).toEqual([{ author: "agent:second", rev: 3 }]);
    } finally {
        reader.close();
        writer.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("snapshot fallback and capped history leave older changes unmarked", () => withStore((store) => {
    const note = store.create({ title: "Map", text: "old\n\nchanging 0\n", author: "person" });
    store.save({ id: note.id, baseRev: 1, text: "OLD\n\nchanging 0\n", author: "old" });
    for (let rev = 3; rev <= 55; rev++) {
        store.save({ id: note.id, baseRev: rev - 1, text: `OLD\n\nchanging ${rev}\n`, author: `agent:${rev}` });
    }
    const result = store.changes(note.id, 1);
    expect("text" in result && result.text).toBe("OLD\n\nchanging 55\n");
    expect(result.revisions).toHaveLength(50);
    expect(result.revisions[0]).toEqual({ rev: 55, author: "agent:55" });
    expect(result.revisions[49]).toEqual({ rev: 6, author: "agent:6" });
    expect(result.marks).toEqual([{ start: 5, end: 17, author: "agent:55", rev: 55 }]);
}));
