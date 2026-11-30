import { expect, test } from "bun:test";
import { InvalidNoteMergeError, MAX_NOTE_BYTES, NotesStore } from "../../../extensions/notes/store.ts";
import type { NoteTextChange } from "../../../extensions/notes/types.ts";

const NO_ID_CHANGES = { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] };

function withMemory(run: (store: NotesStore) => void): void {
    const store = NotesStore.open(":memory:");
    try {
        run(store);
    } finally {
        store.close();
    }
}

function applyChanges(text: string, changes: readonly NoteTextChange[]): string {
    const parts: string[] = [];
    let position = 0;
    for (const change of changes) {
        expect(change.from).toBeGreaterThanOrEqual(position);
        expect(change.to).toBeGreaterThanOrEqual(change.from);
        parts.push(text.slice(position, change.from), change.insert);
        position = change.to;
    }
    parts.push(text.slice(position));
    return parts.join("");
}

test("a clean save updates text and search, while a no-op makes no revision", () => {
    withMemory((store) => {
        const text = "船\tfirst\r\nsecond\nlast";
        const note = store.create({ title: "Chart", text, author: "person", now: 1 });
        expect(store.save({ id: note.id, baseRev: 1, text, author: "person", now: 2 }))
            .toEqual({ rev: 1, merged: false, patch: null, conflicts: [], rejected_conflict_updates: [], ids: NO_ID_CHANGES, broken_links: [], broken_links_total: 0 });
        expect(store.read(note.id)?.updatedAt).toBe(1);
        const changed = "船\tfirst\r\nchanged\nlast\n";
        expect(store.save({ id: note.id, baseRev: 1, text: changed, author: "person", now: 3 }))
            .toEqual({ rev: 2, merged: false, patch: null, conflicts: [], rejected_conflict_updates: [], ids: NO_ID_CHANGES, broken_links: [], broken_links_total: 0 });
        expect(store.read(note.id)).toMatchObject({ text: changed, headRev: 2, bytes: Buffer.byteLength(changed), updatedAt: 3 });
        expect(store.search("changed").notes[0]?.id).toBe(note.id);
        expect(store.history(note.id).revisions).toMatchObject([
            { rev: 2, baseRev: 1, author: "person", kind: "save", createdAt: 3 },
            { rev: 1, baseRev: 0, kind: "create" },
        ]);
        expect(store.revision(note.id, 1)).toBe(text);
        expect(store.revision(note.id, 2)).toBe(changed);
    });
});

test("a behind save merges independent changes and returns the change from its input", () => {
    withMemory((store) => {
        const base = "one\ntwo\nthree\nfour\n";
        const note = store.create({ title: "Chart", text: base, author: "person", now: 1 });
        const head = "one\nTWO\nthree\nfour\n";
        const mine = "one\ntwo\nTHREE\nfour\n";
        store.save({ id: note.id, baseRev: 1, text: head, author: "editor:a", now: 2 });
        const result = store.save({ id: note.id, baseRev: 1, text: mine, author: "editor:b", now: 3 });
        expect(result).toMatchObject({ rev: 3, merged: true, conflicts: [] });
        expect(result.patch).not.toBeNull();
        expect(result.patch).toEqual([{ from: 4, to: 8, insert: "TWO\n" }]);
        expect(applyChanges(mine, result.patch!)).toBe("one\nTWO\nTHREE\nfour\n");
        expect(store.read(note.id)?.text).toBe("one\nTWO\nTHREE\nfour\n");
        expect(store.history(note.id).revisions[0]).toMatchObject({ rev: 3, baseRev: 1, author: "editor:b", kind: "merge" });
        expect(store.revision(note.id, 2)).toBe(head);
    });
});

test("@core retried saves and shared edits do not duplicate text or create conflicts", () => {
    withMemory((store) => {
        const base = "one\ntwo\nthree\n";
        const note = store.create({ title: "Chart", text: base, author: "person", now: 1 });
        const head = "one\ninserted\ntwo\nthree\n";
        store.save({ id: note.id, baseRev: 1, text: head, author: "editor:a", now: 2 });
        expect(store.save({ id: note.id, baseRev: 1, text: head, author: "editor:a", now: 3 }))
            .toEqual({ rev: 2, merged: true, patch: null, conflicts: [], rejected_conflict_updates: [], ids: NO_ID_CHANGES, broken_links: [], broken_links_total: 0 });
        const incoming = "one\ninserted\ntwo\nTHREE\n";
        expect(store.save({ id: note.id, baseRev: 1, text: incoming, author: "editor:b", now: 4 }))
            .toEqual({ rev: 3, merged: true, patch: null, conflicts: [], rejected_conflict_updates: [], ids: NO_ID_CHANGES, broken_links: [], broken_links_total: 0 });
        expect(store.read(note.id)?.text).toBe(incoming);
        expect(store.history(note.id).revisions.map((entry) => entry.rev)).toEqual([3, 2, 1]);
    });
});

test("an overlapping save persists a conflict even when no text changes", () => {
    withMemory((store) => {
        const base = "Launch on Friday";
        const note = store.create({ title: "Launch", text: base, author: "person", now: 1 });
        store.save({ id: note.id, baseRev: 1, text: "Launch on Monday", author: "editor:a", now: 2 });
        const result = store.save({ id: note.id, baseRev: 1, text: "Launch on Friday with toast", author: "editor:b", now: 3 });
        expect(result.rev).toBe(2);
        expect(result.merged).toBe(true);
        expect(applyChanges("Launch on Friday with toast", result.patch!)).toBe("Launch on Monday");
        expect(result.conflicts).toEqual([{
            id: expect.any(Number), doc: note.id, rev: 2, at: 0, blockId: null, kept: "Launch on Monday", base,
            mine: "Launch on Friday with toast", suggested: "Launch on Monday with toast",
            author: "editor:b", keptAuthor: "editor:a", state: "open", createdAt: 3,
        }]);
        expect(store.read(note.id)).toMatchObject({ headRev: 2, text: "Launch on Monday", updatedAt: 2 });
        expect(store.history(note.id).revisions).toHaveLength(2);
    });
});

test("@core a merge keeps the head placement and reports the stripped ID", () => {
    withMemory((store) => {
        const base = "one\ntwo\n";
        const note = store.create({ title: "Chart", text: base, author: "person", now: 1 });
        const head = "one ^id\ntwo\n";
        const incoming = "one\ntwo ^id\n";
        store.save({ id: note.id, baseRev: 1, text: head, author: "editor:a", now: 2 });
        const result = store.save({ id: note.id, baseRev: 1, text: incoming, author: "editor:b", now: 3 });
        expect(result).toMatchObject({
            rev: 2, merged: true, conflicts: [], ids: { strippedIds: ["id"] },
        });
        expect(applyChanges(incoming, result.patch!)).toBe(head);
        expect(store.read(note.id)).toMatchObject({ headRev: 2, text: head, updatedAt: 2 });
        expect(store.history(note.id).revisions).toHaveLength(2);
    });
});

test("pasted duplicate IDs are stripped and reported on clean and behind saves", () => {
    withMemory((store) => {
        const base = "one ^id\ntwo\n";
        const incoming = "one ^id\ntwo ^id\n";
        const note = store.create({ title: "Chart", text: base, author: "person", now: 1 });
        const clean = store.save({ id: note.id, baseRev: 1, text: incoming, author: "editor:a", now: 2 });
        expect(clean).toMatchObject({ rev: 1, merged: false, conflicts: [], ids: { strippedIds: ["id"] } });
        expect(applyChanges(incoming, clean.patch!)).toBe(base);
        const head = `${base}head\n`;
        store.save({ id: note.id, baseRev: 1, text: head, author: "editor:a", now: 3 });
        const behind = store.save({ id: note.id, baseRev: 1, text: incoming, author: "editor:b", now: 4 });
        expect(behind).toMatchObject({ rev: 2, merged: true, conflicts: [], ids: { strippedIds: ["id"] } });
        expect(applyChanges(incoming, behind.patch!)).toBe(head);
        expect(store.read(note.id)).toMatchObject({ headRev: 2, text: head, updatedAt: 3 });
    });
});

test("existing duplicate IDs remain in the document and are reported", () => {
    withMemory((store) => {
        const base = "One ^x\nTwo ^x\nThree\n";
        const note = store.create({ title: "Chart", text: base, author: "import", now: 1 });
        const text = "One ^x\nTwo ^x\nChanged\n";
        const result = store.save({ id: note.id, baseRev: 1, text, author: "person", now: 2 });
        expect(result).toMatchObject({ rev: 2, merged: false, patch: null, ids: { duplicates: ["x"] } });
        expect(store.read(note.id)?.text).toBe(text);
    });
});

test("an ambiguous merged ID is rejected with its message and no changes", () => {
    withMemory((store) => {
        const base = "same ^a\nsame ^b\ntail\n";
        const head = "same edited ^a\nsame ^b\ntail\n";
        const note = store.create({ title: "Chart", text: base, author: "person", now: 1 });
        store.save({ id: note.id, baseRev: 1, text: head, author: "editor:a", now: 2 });
        let failure: unknown;
        try {
            store.save({ id: note.id, baseRev: 1, text: "same\nsame\ntail\n", author: "editor:b", now: 3 });
        } catch (error) {
            failure = error;
        }
        expect(failure).toBeInstanceOf(InvalidNoteMergeError);
        expect(failure).toMatchObject({
            code: "invalid_merge",
            failures: [{
                kind: "ambiguous_id",
                message: "Repeated paragraphs lost their IDs. Restore the paragraph IDs and retry.",
            }],
        });
        if (!(failure instanceof InvalidNoteMergeError)) throw new Error("expected an invalid merge");
        const identityFailure = failure.failures[0];
        if (identityFailure?.kind !== "ambiguous_id") throw new Error("expected an ambiguous ID");
        expect(identityFailure.message).toContain("Restore the paragraph IDs");
        expect(store.read(note.id)).toMatchObject({ headRev: 2, text: head, updatedAt: 2 });
        expect(store.history(note.id).revisions).toHaveLength(2);
    });
});

test("restore writes a new revision without discarding the old revisions", () => {
    withMemory((store) => {
        const note = store.create({ title: "Chart", text: "first\r\n", author: "person", now: 1 });
        store.save({ id: note.id, baseRev: 1, text: "second\n", author: "person", now: 2 });
        store.save({ id: note.id, baseRev: 2, text: "third", author: "person", now: 3 });
        expect(store.restore({ id: note.id, rev: 1, author: "person", now: 4 })).toEqual({ rev: 4 });
        expect(store.read(note.id)).toMatchObject({ headRev: 4, text: "first\r\n", updatedAt: 4 });
        expect([1, 2, 3, 4].map((rev) => store.revision(note.id, rev)))
            .toEqual(["first\r\n", "second\n", "third", "first\r\n"]);
        expect(store.history(note.id).revisions[0]).toMatchObject({ rev: 4, baseRev: 3, kind: "restore" });
        expect(store.restore({ id: note.id, rev: 4, author: "person", now: 5 })).toEqual({ rev: 5 });
        expect(store.revision(note.id, 4)).toBe("first\r\n");
    });
});

test("invalid revisions, deleted notes and oversized saves are refused without writing", () => {
    withMemory((store) => {
        const note = store.create({ title: "Chart", text: "first", author: "person", now: 1 });
        for (const baseRev of [0, -1, 1.5, 2]) {
            expect(() => store.save({ id: note.id, baseRev, text: "changed", author: "person" })).toThrow("invalid base revision");
        }
        for (const rev of [0, -1, 1.5, 2]) {
            expect(() => store.revision(note.id, rev)).toThrow("invalid note revision");
            expect(() => store.restore({ id: note.id, rev, author: "person" })).toThrow("invalid note revision");
        }
        expect(() => store.save({ id: note.id, baseRev: 1, text: "é".repeat(MAX_NOTE_BYTES / 2 + 1), author: "person" }))
            .toThrow("note text exceeds the 1 MiB limit");
        expect(store.read(note.id)).toMatchObject({ headRev: 1, text: "first" });
        expect(store.history(note.id).revisions).toHaveLength(1);
        store.delete(note.id);
        expect(() => store.save({ id: note.id, baseRev: 1, text: "changed", author: "person" })).toThrow("note not found");
        expect(() => store.revision(note.id, 1)).toThrow("note not found");
        expect(() => store.restore({ id: note.id, rev: 1, author: "person" })).toThrow("note not found");
    });
});

test("invalid base and missing note errors carry actionable codes", () => {
    withMemory((store) => {
        const note = store.create({ title: "Chart", text: "first", author: "person", now: 1 });
        const errorFrom = (run: () => unknown): unknown => {
            try {
                run();
            } catch (error) {
                return error;
            }
            throw new Error("expected the operation to fail");
        };
        for (const baseRev of [0, -1, 1.5, 2, NaN, Infinity]) {
            expect(errorFrom(() => store.save({ id: note.id, baseRev, text: "changed", author: "person" })))
                .toMatchObject({ code: "invalid_base_revision", message: "invalid base revision" });
        }
        const missingErrors = (id: string): unknown[] => [
            errorFrom(() => store.save({ id, baseRev: 1, text: "changed", author: "person" })),
            errorFrom(() => store.revision(id, 1)),
            errorFrom(() => store.restore({ id, rev: 1, author: "person" })),
        ];
        for (const error of missingErrors("missing")) {
            expect(error).toMatchObject({ code: "note_not_found", message: "note not found" });
        }
        store.delete(note.id);
        for (const error of missingErrors(note.id)) {
            expect(error).toMatchObject({ code: "note_not_found", message: "note not found" });
        }
    });
});

test("a merge larger than 1 MiB is refused even when each input fits", () => {
    withMemory((store) => {
        const note = store.create({ title: "Chart", text: "a\n\nb", author: "person", now: 1 });
        const head = `${"h".repeat(600_000)}\n\nb`;
        const mine = `a\n\n${"m".repeat(600_000)}`;
        store.save({ id: note.id, baseRev: 1, text: head, author: "editor:a", now: 2 });
        expect(() => store.save({ id: note.id, baseRev: 1, text: mine, author: "editor:b", now: 3 }))
            .toThrow("note text exceeds the 1 MiB limit");
        expect(store.read(note.id)).toMatchObject({ headRev: 2, text: head, updatedAt: 2 });
        expect(store.history(note.id).revisions).toHaveLength(2);
        expect(store.revision(note.id, 1)).toBe("a\n\nb");
    });
});
