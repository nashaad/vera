import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import type { VeraExtensionRequestContext } from "../../../src/sdk/extensions.ts";

interface HistoryResult {
    readonly revisions: readonly { readonly rev: number; readonly author: string }[];
    readonly next_before: number | null;
}

async function withPage(run: (post: (name: string, payload: JsonValue) => Promise<Response>, root: string) => Promise<void>): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-history-requests-"));
    const handlers = new Map<string, (payload: JsonValue, context: VeraExtensionRequestContext) => JsonValue | Promise<JsonValue>>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    try {
        activate({
            storage: { profile: root, machine: root },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
            requests: { handle: (name: string, handler: (payload: JsonValue, context: VeraExtensionRequestContext) => JsonValue | Promise<JsonValue>) => handlers.set(name, handler) },
            tools: { register: () => {} },
        } as never);
        activatePage({
            route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
            host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload, {
                origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
                signal: AbortSignal.timeout(30_000),
            }) },
        } as never);
        await run(async (name, payload) => {
            const request = new Request(`http://localhost/${name}`, { method: "POST", body: JSON.stringify(payload) });
            return routes.get(name)!(request, new URL(request.url));
        }, root);
    } finally {
        if (dispose !== undefined) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
}

async function json<T = unknown>(response: Response, status = 200): Promise<T> {
    expect(response.status).toBe(status);
    return await response.json() as T;
}

test("@core save request accepts deferred fold batches", async () => {
    await withPage(async (post, root) => {
        const created = await json<{ id: string }>(await post("create", { title: "Crow", text: "one\nbetween\ntwo" }));
        const db = new Database(join(root, "notes.db"));
        try {
            db.exec("PRAGMA busy_timeout = 5000");
            const add = (at: number, kept: string, mine: string) => Number(db.query(`INSERT INTO conflicts
                (doc, rev, at, kept, base, mine, author, state, created_at) VALUES (?, 1, ?, ?, 'base', ?, 'person', 'open', 1)`)
                .run(created.id, at, kept, mine).lastInsertRowid);
            const first = add(0, "one", "first draft");
            const second = add(2, "two", "second draft");
            await json(await post("save", { id: created.id, base_rev: 1, text: "one\nbetween\ntwo", conflict_updates: [
                { id: first, mine: "", fold_ids: [second], defer_mine: true },
            ] }));
            expect(await json(await post("conflicts", { id: created.id, state: "open" }))).toMatchObject({
                conflicts: [{ id: first, mine: "first draft\nbetween\nsecond draft" }],
            });
        } finally { db.close(); }
    });
});

test("@core save request accepts snake case folds and rejects malformed updates atomically", async () => {
    await withPage(async (post, root) => {
        const created = await json<{ id: string }>(await post("create", { title: "Crow", text: "one\nbetween\ntwo" }));
        using db = new Database(join(root, "notes.db"));
        db.exec("PRAGMA busy_timeout = 5000");
        const add = (at: number, kept: string) => Number(db.query(`INSERT INTO conflicts
            (doc, rev, at, kept, base, mine, author, state, created_at) VALUES (?, 1, ?, ?, 'base', 'draft', 'person', 'open', 1)`)
            .run(created.id, at, kept).lastInsertRowid);
        const first = add(0, "one"), second = add(2, "two");
        for (const conflict_updates of [null, [{ id: first, mine: "x", fold_ids: [first] }], [{ id: first, mine: "x", fold_ids: "bad" }], [{ id: first, mine: "x", fold_ids: [second, 0] }]]) {
            expect((await post("save", { id: created.id, base_rev: 1, text: "changed", conflict_updates } as JsonValue)).status).toBe(400);
        }
        expect(await json(await post("read", { id: created.id }))).toMatchObject({ rev: 1, text: "one\nbetween\ntwo" });
        expect(await json(await post("save", { id: created.id, base_rev: 1, text: "one\nbetween\ntwo", conflict_updates: [{ id: first, mine: "draft whole", fold_ids: [second] }] }))).toMatchObject({ rev: 1, conflicts: [] });
        expect(await json(await post("conflicts", { id: created.id, state: "open" }))).toMatchObject({ conflicts: [{ id: first, mine: "draft whole" }] });
    });
});
