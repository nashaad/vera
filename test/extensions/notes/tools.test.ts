import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { activate } from "../../../extensions/notes/extension.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { VeraExtensionToolRequest, VeraExtensionToolSpec } from "../../../src/sdk/extensions.ts";

interface Fixture {
    readonly root: string;
    readonly store: NotesStore;
    call(name: string, input: Record<string, unknown>, session?: string | null): Promise<{
        output: string;
        isError?: boolean;
        presentation?: unknown;
        data: any;
    }>;
}

async function fixture(
    run: (f: Fixture) => Promise<void>,
    pageUrl: string | null = "http://localhost/notes",
): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), "notes-tools-"));
    const tools = new Map<string, VeraExtensionToolSpec>();
    let dispose: (() => void | Promise<void>) | undefined;
    let store: NotesStore | undefined;
    try {
        activate({
            storage: { profile: root, machine: root },
            annex: { pageUrl: () => pageUrl ?? undefined },
            tools: { register: (spec: VeraExtensionToolSpec) => tools.set(spec.name, spec) },
            requests: { handle: () => {} },
            onDispose: (callback: () => void | Promise<void>) => { dispose = callback; },
        } as never);
        store = NotesStore.open(join(root, "notes.db"));
        const call = async (name: string, input: Record<string, unknown>, session: string | null = "s1") => {
            const request = {
                input,
                workspace: root,
                ...(session === null ? {} : { sessionId: session }),
                signal: new AbortController().signal,
            } as VeraExtensionToolRequest;
            const result = await tools.get(name)!.run(request);
            return { ...result, data: JSON.parse(result.output) };
        };
        await run({ root, store, call });
    } finally {
        store?.close();
        await dispose?.();
        rmSync(root, { recursive: true, force: true });
    }
}

test("@core create, find and read notes through the Notes process", async () => {
    await fixture(async ({ store, call }) => {
        const created = await call("note_create", { title: "Crow chart", text: "treasure below" });
        expect(created.data).toEqual({ id: expect.any(String), rev: 1 });
        expect(store.history(created.data.id).revisions[0]).toMatchObject({ author: "agent:s1", kind: "create" });

        for (let i = 0; i < 25; i++) {
            store.create({ title: `Chart ${i}`, text: `treasure ${i}`, author: "user" });
        }
        const found = await call("note_find", { query: "treasure" });
        expect(found.data.notes).toHaveLength(20);
        expect(found.data.notes[0]).toMatchObject({
            id: expect.any(String),
            title: expect.any(String),
            updated: expect.any(Number),
            snippet: expect.any(String),
        });

        const read = await call("note_read", { id: created.data.id });
        expect(read.data).toMatchObject({ rev: 1, title: "Crow chart", text: "treasure below", total_lines: 1 });
    });
});

test("@core read pages by heading, offset and limit", async () => {
    await fixture(async ({ store, call }) => {
        const text = "# Map\nfirst\n## Cove\nsecond\n## Ship\nthird\n";
        const note = store.create({ title: "Map", text, author: "user" });

        expect((await call("note_read", { id: note.id })).data)
            .toMatchObject({ rev: 1, title: "Map", text, total_lines: 6, next_offset: null });
        expect((await call("note_read", { id: note.id, heading: "Cove" })).data)
            .toMatchObject({ text: "## Cove\nsecond\n", total_lines: 2 });
        expect((await call("note_read", { id: note.id, offset: 2, limit: 2 })).data)
            .toMatchObject({ text: "first\n## Cove\n", total_lines: 6, next_offset: 4 });
    });
});

test("@core read caps an oversized UTF-8 line without splitting a character", async () => {
    await fixture(async ({ store, call }) => {
        const line = "é".repeat(140_000) + "\n";
        const note = store.create({ title: "Long", text: `short\n${line}end`, author: "user" });
        const result = (await call("note_read", { id: note.id, offset: 2 })).data;
        expect(result.truncated_lines).toEqual([{ index: 2, bytes: Buffer.byteLength(line) }]);
        expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(256 * 1024);
        expect(result.text).not.toContain("�");
        expect(result.next_offset).toBe(3);
        expect((await call("note_read", { id: note.id, offset: 3 })).data.text).toBe("end");
    });
});

test("@core patch supports all operations and reports retained ids", async () => {
    await fixture(async ({ store, call }) => {
        const note = store.create({ title: "Map", text: "Crow chart ^chart\n\nSail home\n", author: "user" });
        const result = await call("note_patch", {
            id: note.id,
            base_rev: 1,
            ops: [
                { op: "replace", anchor: "Crow chart ^chart", text: "Crow map ^42" },
                { op: "insert_before", anchor: "Sail", text: "Now " },
                { op: "insert_after", anchor: "home", text: " safely" },
            ],
        });
        expect(result.isError).toBeUndefined();
        expect(result.data).toMatchObject({ rev: 2, kept_ids: ["chart"], escaped: 1 });
        expect(store.read(note.id)!.text).toContain("Now Sail home safely");
        expect(store.read(note.id)!.text).toContain("\\^42");
        expect(store.history(note.id).revisions[0]).toMatchObject({ author: "agent:s1", kind: "patch" });
    });
});

test("@core patch refuses missing and ambiguous anchors and stale paragraphs", async () => {
    await fixture(async ({ store, call }) => {
        const note = store.create({ title: "Map", text: "crow repeats crow\n", author: "user" });
        const patch = (anchor: string) => call("note_patch", {
            id: note.id,
            base_rev: 1,
            ops: [{ op: "replace", anchor, text: "bird" }],
        });
        expect((await patch("missing")).data.error).toBe("anchor_not_found");
        expect((await patch("crow")).data.error).toBe("anchor_ambiguous");
        store.save({ id: note.id, baseRev: 1, text: "crow repeats crow at dusk\n", author: "user" });
        const stale = await patch("repeats");
        expect(stale.isError).toBe(true);
        expect(stale.data.error).toBe("paragraph_changed");
        expect(store.read(note.id)!.headRev).toBe(2);
    });
});

test("@core write tools link to Notes and fail closed without a session", async () => {
    await fixture(async ({ store, call }) => {
        const created = await call("note_create", { title: "Map", text: "crow" });
        const id = created.data.id;
        const expected = { kind: "tool_notice", link: { title: "Map", page: "notes", query: { note: id } } };
        expect(created.presentation).toMatchObject(expected);
        const patched = await call("note_patch", {
            id,
            base_rev: 1,
            ops: [{ op: "replace", anchor: "crow", text: "ship" }],
        });
        expect(patched.presentation).toMatchObject(expected);

        const before = store.read(id);
        for (const [name, input] of [
            ["note_create", { title: "no", text: "no" }],
            ["note_patch", { id, base_rev: 2, ops: [{ op: "replace", anchor: "ship", text: "no" }] }],
        ] as const) {
            expect((await call(name, input, null)).isError).toBe(true);
        }
        expect(store.read(id)).toEqual(before);
    });
});

test("writes still succeed with an unavailable annex and say so", async () => {
    await fixture(async ({ call }) => {
        const result = await call("note_create", { title: "Map", text: "crow" });
        expect(result.data.rev).toBe(1);
        expect(result.presentation).toEqual({ kind: "tool_notice", text: "The Notes page is unavailable." });
    }, null);
});
