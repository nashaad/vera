import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyAnchoredPatch } from "../../../extensions/notes/core/index.ts";
import { activate } from "../../../extensions/notes/extension.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { NoteTextChange, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { examples } from "../../fixtures/notes/examples.ts";

interface RequestContext {
    readonly signal: AbortSignal;
    readonly origin: { readonly kind: "host-extension" } | { readonly kind: "extension-page"; readonly extensionId: string; readonly pageId: string };
    readonly caller?: string;
}

type Handler = (payload: unknown, context: RequestContext) => unknown;

async function withNotes(run: (store: NotesStore, request: (name: string, payload: unknown, caller?: string) => unknown) => Promise<void>): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-editor-contract-"));
    const handlers = new Map<string, Handler>();
    let dispose: (() => void | Promise<void>) | undefined;
    let store: NotesStore | undefined;
    try {
        activate({
            storage: { profile: root, machine: join(root, "machine") },
            requests: { handle: (name: string, handler: Handler) => { handlers.set(name, handler); } },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        } as never);
        store = NotesStore.open(join(root, "notes.db"));
        const request = (name: string, payload: unknown, caller?: string): unknown => {
            const handler = handlers.get(name);
            if (handler === undefined) throw new Error(`missing registered request: ${name}`);
            const origin = caller === undefined
                ? { kind: "extension-page" as const, extensionId: "vera.notes", pageId: "notes" }
                : { kind: "host-extension" as const };
            return handler(payload, { caller, origin, signal: AbortSignal.timeout(30_000) });
        };
        await request("list", {});
        await run(store, request);
    } finally {
        store?.close();
        if (dispose !== undefined) await dispose();
        rmSync(root, { recursive: true, force: true });
    }
}

function applyChanges(text: string, changes: readonly NoteTextChange[] | null): string {
    if (changes === null) return text;
    let result = "";
    let offset = 0;
    for (const change of changes) {
        expect(change.from).toBeGreaterThanOrEqual(offset);
        expect(change.to).toBeGreaterThanOrEqual(change.from);
        result += text.slice(offset, change.from) + change.insert;
        offset = change.to;
    }
    return result + text.slice(offset);
}

for (const name of ["F", "J", "K", "P"] as const) {
    test(`@core Notes editor contract ${name}: stale request saves merge`, async () => {
        await withNotes(async (store, request) => {
            const fixture = examples[name];
            const note = store.create({ title: "Chart", text: fixture.base, author: "person" });
            expect(await request("read", { id: note.id })).toEqual({ rev: 1, title: "Chart", text: fixture.base });
            expect(await request("save", { id: note.id, base_rev: 1, text: fixture.head }, "crow.a"))
                .toMatchObject({ rev: 2, merged: false, conflicts: [] });
            const result = await request("save", { id: note.id, base_rev: 1, text: fixture.mine }, "crow.b") as SaveNoteResult;
            expect(result).toMatchObject({ rev: 3, merged: true, conflicts: [] });
            expect(applyChanges(fixture.mine, result.patch)).toBe(fixture.expected);
            expect(await request("read", { id: note.id })).toEqual({ rev: 3, title: "Chart", text: fixture.expected });
            expect(store.history(note.id).revisions).toMatchObject([
                { rev: 3, baseRev: 1, author: "editor:crow.b", kind: "merge" },
                { rev: 2, baseRev: 1, author: "editor:crow.a", kind: "save" },
                { rev: 1, baseRev: 0, kind: "create" },
            ]);
            expect([1, 2, 3].map((rev) => store.revision(note.id, rev)))
                .toEqual([fixture.base, fixture.head, fixture.expected]);
        });
    });
}

for (const name of ["H", "I", "toast"] as const) {
    test(`@core Notes editor contract ${name}: stale request reports conflict`, async () => {
        await withNotes(async (store, request) => {
            const fixture = examples[name];
            const note = store.create({ title: "Chart", text: fixture.base, author: "person" });
            await request("save", { id: note.id, base_rev: 1, text: fixture.head }, "crow.a");
            const result = await request("save", { id: note.id, base_rev: 1, text: fixture.mine }, "crow.b") as SaveNoteResult;
            expect(result).toMatchObject({ rev: 2, merged: true, conflicts: [{ ...fixture.conflict, doc: note.id, rev: 2, author: "editor:crow.b", state: "open" }] });
            expect(result.conflicts).toHaveLength(1);
            expect(applyChanges(fixture.mine, result.patch)).toBe(fixture.expected);
            expect(await request("read", { id: note.id })).toEqual({ rev: 2, title: "Chart", text: fixture.expected });
            expect(store.history(note.id).revisions.map((entry) => entry.rev)).toEqual([2, 1]);
            expect(store.revision(note.id, 1)).toBe(fixture.base);
            expect(store.revision(note.id, 2)).toBe(fixture.head);
        });
    });
}

test("@core Notes editor contract saves drafts and reports rejected updates", async () => {
    await withNotes(async (store, request) => {
        const note = store.create({ title: "Chart", text: "crow\n\nmap", author: "person" });
        await request("save", { id: note.id, base_rev: 1, text: "raven\n\nmap" }, "crow.a");
        const late = await request("save", { id: note.id, base_rev: 1, text: "pirate\n\nmap" }, "crow.b") as SaveNoteResult;
        const conflict = late.conflicts[0]!;
        expect(conflict).toMatchObject({ author: "editor:crow.b", keptAuthor: "editor:crow.a", at: 0 });
        const update = await request("save", {
            id: note.id, base_rev: 2, text: "raven\n\nchart",
            conflict_updates: [{ id: conflict.id, mine: "pirate captain" }],
        }, "crow.b") as SaveNoteResult;
        expect(update.rejected_conflict_updates).toEqual([]);
        expect(store.conflicts(note.id, { state: "open" }).conflicts[0]!.mine).toBe("pirate captain");
        store.resolve({ conflict: conflict.id, choice: "theirs", author: "person" });
        const rejected = await request("save", {
            id: note.id, base_rev: update.rev, text: "raven\n\ngolden chart",
            conflict_updates: [{ id: conflict.id, mine: "stale draft" }],
        }, "crow.b") as SaveNoteResult;
        expect(rejected.rejected_conflict_updates).toEqual([conflict.id]);
        expect(store.read(note.id)!.text).toBe("raven\n\ngolden chart");
    });
});

test("@core Notes editor contract L: request saves preserve moved-section merge outcomes", async () => {
    await withNotes(async (store, request) => {
        const fixture = examples.L;
        for (const [mine, expected] of [
            [fixture.risks, fixture.expectedRisks.text],
            [fixture.checklist, fixture.expectedChecklist],
        ] as const) {
            const note = store.create({ title: "Move", text: fixture.base, author: "person" });
            await request("save", { id: note.id, base_rev: 1, text: fixture.head }, "crow.a");
            const result = await request("save", { id: note.id, base_rev: 1, text: mine }, "crow.b") as SaveNoteResult;
            expect(applyChanges(mine, result.patch)).toBe(expected);
            expect(await request("read", { id: note.id })).toMatchObject({ text: expected });
            if (mine === fixture.risks) expect(result.conflicts).toMatchObject(fixture.expectedRisks.conflicts);
            else expect(result.conflicts).toEqual([]);
        }
    });
});

test("@core Notes editor contract E: request save retains earlier revision in store", async () => {
    await withNotes(async (store, request) => {
        const fixture = examples.E;
        const note = store.create({ title: "Chart", text: fixture.base, author: "person" });
        await request("save", { id: note.id, base_rev: 1, text: fixture.head });
        expect(await request("read", { id: note.id })).toEqual({ rev: 2, title: "Chart", text: fixture.head });
        expect(store.revision(note.id, 1)).toBe(fixture.expected);
        expect(store.history(note.id, { limit: 1 })).toMatchObject({ revisions: [{ rev: 2, author: "person" }], nextBefore: 2 });
        expect(store.history(note.id, { before: 2, limit: 1 })).toMatchObject({ revisions: [{ rev: 1 }], nextBefore: null });
    });
});

test("@core Notes editor contract B: missing and ambiguous anchors at core seam", () => {
    const { base, missing, ambiguous, matches } = examples.B;
    expect(applyAnchoredPatch(base, base, [{ op: "replace", anchor: missing, text: "" }], 8))
        .toEqual({ ok: false, error: "anchor_not_found", head_rev: 8 });
    expect(applyAnchoredPatch(base, base, [{ op: "replace", anchor: ambiguous, text: "" }], 8))
        .toEqual({ ok: false, error: "anchor_ambiguous", matches });
});
