import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import { searchNotes } from "../../../extensions/notes/queries.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { NotesRefusal } from "../../../extensions/notes/store/refusal.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";

const LIMIT = "Search is limited to 1,000 characters and 16 words.";
const SIXTEEN_WORDS = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen";
const SEVENTEEN_WORDS = `${SIXTEEN_WORDS} seventeen`;

function refusal(action: () => unknown): void {
    try {
        action();
        throw new Error("Expected search to be refused");
    } catch (error) {
        expect(error).toBeInstanceOf(NotesRefusal);
        expect(error).toMatchObject({ status: 400, message: LIMIT });
    }
}

test("@core search limits apply before SQLite and to both store callers", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-search-limits-"));
    const path = join(root, "notes.db");
    let store = NotesStore.open(path);
    try {
        const note = store.create({ title: "Harbor", text: "crow charts harbor sails map tide", author: "person" });
        store.close();
        store = NotesStore.open(path);
        for (const search of [(query: string) => store.search(query), (query: string) => store.find(query)]) {
            expect(search("harbor ".repeat(100)).notes.map(item => item.id)).toEqual([note.id]);
            expect(search("Harbor harbor HARBOR charts").notes.map(item => item.id)).toEqual([note.id]);
            expect(search("CROW charts harbor sails map tide").notes.map(item => item.id)).toEqual([note.id]);
            expect(search(SIXTEEN_WORDS).notes).toEqual([]);
            expect(search(`${SIXTEEN_WORDS} ONE two`).notes).toEqual([]);
            expect(search("x".repeat(1000)).notes).toEqual([]);
            expect(search("🐦".repeat(1000)).notes).toEqual([]);
            refusal(() => search("🐦".repeat(1001)));
            refusal(() => search("x".repeat(1001)));
            refusal(() => search(" ".repeat(1001)));
            refusal(() => search(SEVENTEEN_WORDS));
        }
        const closed = new Database(":memory:");
        closed.close();
        refusal(() => searchNotes(closed, "x".repeat(1001), {}, 50, 50));
        refusal(() => searchNotes(closed, SEVENTEEN_WORDS, {}, 50, 50));
    } finally {
        store.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("search folds accents but keeps sharp s and ignores punctuation", () => {
    const store = NotesStore.open(":memory:");
    try {
        const note = store.create({ title: "Straße", text: "c café", author: "person" });
        expect(store.search("strasse").notes).toEqual([]);
        expect(store.search("straße").notes.map(item => item.id)).toEqual([note.id]);
        expect(store.search("c++").notes.map(item => item.id)).toEqual([note.id]);
        expect(store.search("cafe").notes.map(item => item.id)).toEqual([note.id]);
    } finally {
        store.close();
    }
});

test("repeated terms are omitted from the SQLite expression", () => {
    let bindings: unknown[] = [];
    const database = { query: () => ({ all: (...values: unknown[]) => { bindings = values; return []; } }) } as unknown as Database;
    searchNotes(database, "Harbor harbor HARBOR tide tide", {}, 50, 50);
    expect(bindings[0]).toBe('"Harbor"* AND "tide"*');
});

test("list request bodies are bounded before forwarding and host refusals use 400", async () => {
    const root = mkdtempSync(join(tmpdir(), "notes-search-request-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    let forwarded = 0;
    activate({ storage: { profile: root, machine: root }, onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
        tools: { register: () => {} } } as never);
    const stop = activatePage({
        storage: { profile: root, machine: root },
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        host: { request: async (name: string, payload: JsonValue) => {
            forwarded++;
            return handlers.get(name)!(payload, { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" } });
        } },
    } as never);
    const post = async (payload: object) => {
        const request = new Request("http://localhost/list", { method: "POST", body: JSON.stringify(payload) });
        return routes.get("list")!(request, new URL(request.url));
    };
    try {
        for (const query of ["x".repeat(1001), " ".repeat(1001), SEVENTEEN_WORDS]) {
            const response = await post({ query });
            expect(response.status).toBe(400);
            expect(await response.json()).toEqual({ error: LIMIT });
        }
        const before = forwarded;
        const response = await post({ query: "harbor ".repeat(30_000) });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: LIMIT });
        expect(forwarded).toBe(before);
        const valid = await post({ query: "harbor " });
        expect(valid.status).toBe(200);

        const normalTarget = new Request("http://localhost/resolve-link", {
            method: "POST", body: JSON.stringify({ target: "x".repeat(1500) }),
        });
        expect((await routes.get("resolve-link")!(normalTarget, new URL(normalTarget.url))).status).toBe(200);
        const oversized = new Request("http://localhost/resolve-link", {
            method: "POST", body: JSON.stringify({ target: "x".repeat(1024 * 1024 + 1) }),
        });
        const tooLong = await routes.get("resolve-link")!(oversized, new URL(oversized.url));
        expect(tooLong.status).toBe(400);
        expect(await tooLong.json()).toEqual({ error: "Link target exceeds the 1 MiB note limit." });
        const multibyte = new Request("http://localhost/resolve-link", {
            method: "POST", body: JSON.stringify({ target: "港".repeat(350_000) }),
        });
        expect((await routes.get("resolve-link")!(multibyte, new URL(multibyte.url))).status).toBe(400);
        const forwardedBeforeHuge = forwarded;
        const huge = new Request("http://localhost/resolve-link", {
            method: "POST", body: JSON.stringify({ target: "x".repeat(7 * 1024 * 1024) }),
        });
        const hugeResponse = await routes.get("resolve-link")!(huge, new URL(huge.url));
        expect(hugeResponse.status).toBe(400);
        expect(forwarded).toBe(forwardedBeforeHuge);
    } finally {
        await stop();
        await dispose?.();
        rmSync(root, { recursive: true, force: true });
    }
});
