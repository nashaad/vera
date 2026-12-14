import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../../../extensions/notes/extension.ts";
import { activatePage } from "../../../extensions/notes/page-server.ts";
import type { VeraAnnexRouteHandler } from "../../../src/sdk/annex-pages.ts";
import type { JsonValue } from "../../../src/sdk/hooks.ts";
import type { VeraExtensionRequestHandler } from "../../../src/sdk/extensions.ts";

interface HistoryResult {
    readonly revisions: readonly { readonly rev: number; readonly author: string }[];
    readonly next_before: number | null;
}

async function withPage(run: (post: (name: string, payload: JsonValue) => Promise<Response>, root: string) => Promise<void>): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-history-requests-"));
    const handlers = new Map<string, VeraExtensionRequestHandler>();
    const routes = new Map<string, VeraAnnexRouteHandler>();
    let dispose: (() => void | Promise<void>) | undefined;
    try {
        activate({
            storage: { profile: root, machine: root },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
            requests: { handle: (name: string, handler: VeraExtensionRequestHandler) => handlers.set(name, handler) },
            tools: { register: () => {} },
        } as never);
        activatePage({
            route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
            host: { request: async (name: string, payload: JsonValue) => handlers.get(name)!(payload, { signal: AbortSignal.timeout(30_000), origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" } }) },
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

test("@core history requests page revisions and restore without deleting old revisions", async () => {
    await withPage(async (post) => {
        const created = await json<{ id: string }>(await post("create", { title: "Crow chart", text: "First harbor" }));
        for (let revision = 2; revision <= 55; revision++) {
            const result = await json<{ rev: number }>(await post("save", {
                id: created.id, base_rev: revision - 1, text: `Harbor ${revision}`,
            }));
            expect(result.rev).toBe(revision);
        }
        const page = await json<HistoryResult>(await post("history", { id: created.id, limit: 200 }));
        expect(page.revisions).toHaveLength(50);
        expect(page.revisions[0]?.rev).toBe(55);
        expect(page.next_before).toBe(6);
        const older = await json<HistoryResult>(await post("history", { id: created.id, before: page.next_before }));
        expect(older.revisions.map((revision) => revision.rev)).toEqual([5, 4, 3, 2, 1]);
        expect(older.next_before).toBeNull();
        expect(await json<{ text: string }>(await post("revision", { id: created.id, rev: 1 }))).toEqual({ text: "First harbor" });
        expect(await json<{ rev: number }>(await post("restore", { id: created.id, rev: 1 }))).toEqual({ rev: 56 });
        expect(await json<{ text: string }>(await post("revision", { id: created.id, rev: 55 }))).toEqual({ text: "Harbor 55" });
        expect(await json<{ rev: number; title: string; text: string }>(await post("read", { id: created.id }))).toEqual({ rev: 56, title: "Crow chart", text: "First harbor" });
        const after = await json<HistoryResult>(await post("history", { id: created.id, limit: 3 }));
        expect(after.revisions.map((revision) => revision.rev)).toEqual([56, 55, 54]);
        expect(after.revisions[0]).toMatchObject({ rev: 56, author: "person" });
        expect((await post("revision", { id: created.id, rev: 0 })).status).toBe(400);
        expect((await post("history", { id: "missing" })).status).toBe(404);
    });
});

test("@core unanchored conflict requests refuse writing choices and allow theirs", async () => {
    await withPage(async (post, root) => {
        const created = await json<{ id: string }>(await post("create", { title: "Crow chart", text: "Launch Monday" }));
        const database = new Database(join(root, "notes.db"));
        let conflict: number;
        try {
            database.exec("PRAGMA busy_timeout = 5000");
            const row = database.query<{ id: number }, [string]>(
                `INSERT INTO conflicts (doc, rev, kept, base, mine, suggested, author, state, created_at, at, block_id)
                 VALUES (?, 1, 'Launch Monday', 'Launch Friday', 'Launch Tuesday', 'Launch Thursday',
                         'person', 'open', 1, NULL, NULL) RETURNING id`,
            ).get(created.id);
            conflict = row!.id;
        } finally {
            database.close();
        }
        for (const choice of ["mine", "suggested", "edited"] as const) {
            expect(await json<{ error: string }>(await post("resolve", { conflict, choice, text: "Launch Sunday" }), 409))
                .toEqual({ error: "conflict_unanchored" });
        }
        const open = await json<{ conflicts: readonly { id: number; state: string }[] }>(await post("conflicts", { id: created.id, state: "open" }));
        expect(open.conflicts.map((row) => [row.id, row.state])).toEqual([[conflict, "open"]]);
        expect(await json<{ rev: number; text: string }>(await post("read", { id: created.id })))
            .toMatchObject({ rev: 1, text: "Launch Monday" });
        expect(await json<{ error: string }>(await post("restore", { id: created.id, rev: 1 }), 409)).toEqual({ error: "Resolve open conflicts before restoring this note." });
        expect(await json<Record<string, never>>(await post("resolve", { conflict, choice: "theirs" }))).toEqual({});
        expect(await json<{ error: string }>(await post("resolve", { conflict, choice: "theirs" }), 409)).toEqual({ error: "conflict_already_resolved" });
        expect(await json<{ error: string }>(await post("resolve", { conflict: 999999, choice: "theirs" }), 404)).toEqual({ error: "conflict_not_found" });
        const resolved = await json<{ conflicts: readonly { id: number; state: string }[] }>(await post("conflicts", { id: created.id, state: "resolved" }));
        expect(resolved.conflicts.map((row) => [row.id, row.state])).toEqual([[conflict, "theirs"]]);
        expect(await json<{ rev: number; text: string }>(await post("read", { id: created.id })))
            .toMatchObject({ rev: 1, text: "Launch Monday" });
    });
});

test("@core late-save requests resolve each choice after an insertion above the conflict", async () => {
    const examples = [
        { choice: "theirs", paragraph: "Launch on Monday ^launch" },
        { choice: "mine", paragraph: "Launch on Friday with toast ^launch" },
        { choice: "suggested", paragraph: "Launch on Monday with toast ^launch" },
        { choice: "edited", paragraph: "Launch at dawn ^launch" },
    ] as const;
    await withPage(async (post) => {
        for (const example of examples) {
            const created = await json<{ id: string }>(await post("create", {
                title: "Crow chart", text: "Start\nLaunch on Friday ^launch\nCargo waiting\n",
            }));
            await json(await post("save", {
                id: created.id, base_rev: 1, text: "Start\nLaunch on Monday ^launch\nCargo waiting\n",
            }));
            const late = await json<{ rev: number; conflicts: readonly { id: number; at: number; blockId: string }[] }>(await post("save", {
                id: created.id, base_rev: 1, text: "Start\nLaunch on Friday with toast ^launch\nCargo ready\n",
            }));
            expect(late.rev).toBe(3);
            expect(late.conflicts).toHaveLength(1);
            expect(late.conflicts[0]).toMatchObject({ at: 1, blockId: "launch" });
            const conflict = late.conflicts[0]!.id;
            const moved = "Start\nA new map\nLaunch on Monday ^launch\nCargo ready\n";
            await json(await post("save", { id: created.id, base_rev: 3, text: moved }));
            const result = await json(await post("resolve", { conflict, choice: example.choice, text: "Launch at dawn ^launch" }));
            expect(result).toEqual(example.choice === "theirs" ? {} : { rev: 5 });
            expect(await json<{ rev: number; text: string }>(await post("read", { id: created.id }))).toMatchObject({
                rev: example.choice === "theirs" ? 4 : 5,
                text: moved.replace("Launch on Monday ^launch", example.paragraph),
            });
            const resolved = await json<{ conflicts: readonly { id: number; state: string }[] }>(
                await post("conflicts", { id: created.id, state: "resolved" }),
            );
            expect(resolved.conflicts.map((row) => [row.id, row.state])).toEqual([[conflict, example.choice]]);
        }
    });
});

test("@core conflict requests preserve the current paragraph in a stale-choice refusal", async () => {
    await withPage(async (post) => {
        const created = await json<{ id: string }>(await post("create", { title: "Crow chart", text: "Launch Friday ^launch" }));
        await json(await post("save", { id: created.id, base_rev: 1, text: "Launch Monday ^launch" }));
        const late = await json<{ conflicts: readonly { id: number; at: number; blockId: string }[] }>(
            await post("save", { id: created.id, base_rev: 1, text: "Launch Tuesday ^launch" }),
        );
        expect(late.conflicts).toHaveLength(1);
        expect(late.conflicts[0]).toMatchObject({ at: 0, blockId: "launch" });
        const conflict = late.conflicts[0]!.id;
        const open = await json<{ conflicts: readonly { id: number }[] }>(await post("conflicts", { id: created.id, state: "open" }));
        expect(open.conflicts.map((row) => row.id)).toEqual([conflict]);
        await json(await post("save", { id: created.id, base_rev: 2, text: "Launch Wednesday ^launch" }));
        const refusal = await json<{ error: string; current_text: string }>(await post("resolve", { conflict, choice: "mine" }), 409);
        expect(refusal.error).toBe("paragraph_changed");
        expect(refusal.current_text).toContain("Launch Wednesday");
        const stillOpen = await json<{ conflicts: readonly { id: number }[] }>(await post("conflicts", { id: created.id, state: "open" }));
        expect(stillOpen.conflicts.map((row) => row.id)).toEqual([conflict]);
        expect(await json<Record<string, never>>(await post("resolve", { conflict, choice: "theirs" }))).toEqual({});
        const resolved = await json<{ conflicts: readonly { id: number; state: string }[] }>(await post("conflicts", { id: created.id, state: "resolved" }));
        expect(resolved.conflicts.map((row) => [row.id, row.state])).toEqual([[conflict, "theirs"]]);
        expect(await json<{ rev: number; text: string }>(await post("read", { id: created.id }))).toMatchObject({
            rev: 3, text: "Launch Wednesday ^launch",
        });
        expect((await post("resolve", { conflict, choice: "edited" })).status).toBe(400);
        expect((await post("conflicts", { id: created.id, state: "wrong" })).status).toBe(400);
        for (const [name, payload] of [
            ["history", { id: created.id, before: 0 }],
            ["history", { id: created.id, limit: 1.5 }],
            ["revision", { id: created.id, rev: "1" }],
            ["restore", { id: created.id, rev: -1 }],
            ["conflicts", { id: created.id, state: "open", before: -1 }],
            ["resolve", { conflict: 0, choice: "mine" }],
            ["resolve", { conflict, choice: "unknown" }],
        ] as const) {
            expect((await post(name, payload)).status).toBe(400);
        }
    });
});
