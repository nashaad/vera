import { expect, test } from "bun:test";
import { ConflictBuffer, UntrackedConflictError } from "../../../extensions/notes/browser/conflict-buffer.ts";
import { prepareConflictSave } from "../../../extensions/notes/browser/conflict-save.ts";
import type { NoteTextChange } from "../../../extensions/notes/types.ts";

function edit(buffer: ConflictBuffer, text: string, changes: readonly NoteTextChange[]): string {
    buffer.map(changes, text);
    let result = text;
    for (const change of [...changes].reverse()) {
        result = result.slice(0, change.from) + change.insert + result.slice(change.to);
    }
    return result;
}

test("@core resolving text keeps adjacent conflict rows independent", () => {
    const source = "one\ntwo\nthree\n";
    for (const id of [1, 2, 3]) {
        for (const replacement of ["", "crow\n\nflies\n", "crow\r\n\r\nflies\r\n", "same"]) {
            const buffer = new ConflictBuffer();
            const rows = [
                { id: 1, from: 0, to: 4, mine: "first draft", kept: "ONE\n", blockId: "a", foldIds: [10], mineInDocument: false },
                { id: 2, from: 4, to: 8, mine: "second draft", kept: "TWO\n", blockId: "b", foldIds: [20], mineInDocument: false },
                { id: 3, from: 8, to: 14, mine: "third draft", kept: "THREE\n", blockId: "c", foldIds: [30], mineInDocument: false },
            ];
            buffer.replace(rows);
            const chosen = rows[id - 1]!;
            const change = buffer.resolveWithText(id, replacement, source)!;
            expect(change).toEqual({ from: chosen.from, to: chosen.to, insert: replacement });
            const text = source.slice(0, change.from) + change.insert + source.slice(change.to);
            const shift = replacement.length - (chosen.to - chosen.from);
            expect(buffer.list(text)).toEqual(rows.filter((row) => row.id !== id).map((row) => row.from >= chosen.to
                ? { ...row, from: row.from + shift, to: row.to + shift }
                : row));
            expect(buffer.isPaused()).toBe(false);
        }
    }
});

test("@core resolving text rejects overlaps and ambiguous zero-length boundaries atomically", () => {
    const source = "abcdef";
    for (const [from, to] of [[1, 3], [2, 2], [4, 4], [2, 4]]) {
        const buffer = new ConflictBuffer();
        const rows = [
            { id: 1, from: 2, to: 4, mine: "draft", kept: "kept", blockId: "a", foldIds: [7], mineInDocument: false },
            { id: 2, from: from!, to: to!, mine: "other", kept: "other kept", blockId: "b", mineInDocument: false },
        ];
        buffer.replace(rows);
        expect(() => buffer.resolveWithText(1, "replacement", source)).toThrow(UntrackedConflictError);
        expect(buffer.list(source)).toEqual(rows);
        expect(buffer.isPaused()).toBe(false);
    }
    const buffer = new ConflictBuffer();
    buffer.replace([{ id: 1, from: 3, to: 3, mine: "draft", kept: "kept", blockId: null, mineInDocument: false },
        { id: 2, from: 3, to: 5, mine: "other", kept: "kept", blockId: null, mineInDocument: false }]);
    const before = buffer.list(source);
    expect(() => buffer.resolveWithText(1, "x", source)).toThrow(UntrackedConflictError);
    expect(buffer.list(source)).toEqual(before);
    expect(buffer.resolveWithText(99, "x", source)).toBeUndefined();
    buffer.pause();
    expect(buffer.resolveWithText(1, "x", source)).toBeUndefined();
});

test("@core conflict projection retains typing without protecting the next paragraph", () => {
    const buffer = new ConflictBuffer();
    const first = buffer.prepare("Old\nNext\n", "Mine\nNext\n", "Theirs\nNext\n");
    buffer.replace(first.conflicts);
    let text = edit(buffer, first.text, [{ from: 4, to: 4, insert: "!" }]);
    expect(text).toBe("Mine!\nNext\n");
    expect(buffer.project(text)).toBe("Theirs\nNext\n");
    const next = text.indexOf("Next");
    text = edit(buffer, text, [{ from: next, to: next, insert: "New " }]);
    expect(buffer.project(text)).toBe("Theirs\nNew Next\n");
    const id = buffer.list(text)[0]!.id;
    const patch = buffer.resolve(id, "theirs", text);
    text = edit(buffer, text, patch);
    expect(text).toBe("Theirs\nNew Next\n");
});

test("@core repeated-paragraph conflicts keep the draft and project the stored text", () => {
    const base = "same\nsame\nlast\n";
    const mine = "mine\nsame\nlast\n";
    for (const head of ["same\ntheirs\nlast\n", "theirs\nsame\nlast\n"]) {
        const buffer = new ConflictBuffer();
        const result = buffer.prepare(base, mine, head);
        buffer.replace(result.conflicts);
        expect(result.text).toBe(mine);
        expect(buffer.isPaused()).toBe(false);
        expect(buffer.list(result.text)).toHaveLength(1);
        expect(buffer.list(result.text)[0]!.from).toBe(0);
        expect(buffer.project(result.text)).toBe(head);
    }
});

test("@core boundary paragraphs matching the draft retain their counts", () => {
    for (const ending of ["\n", "\r\n"]) {
        for (const boundary of ["start", "end"]) {
            for (const kept of ["Kept K", "Draft M"]) {
                const before = `Before${ending}${ending}`;
                const after = `${ending}${ending}After`;
                const draft = "Draft M";
                const base = before + kept + after;
                const mine = before + draft + after;
                const head = boundary === "start"
                    ? before + draft + ending + ending + kept + after
                    : before + kept + ending + ending + draft + after;
                const buffer = new ConflictBuffer();
                buffer.replace([{ id: 1, from: before.length, to: before.length + draft.length + ending.length, mine: draft + ending, kept: kept + ending, blockId: null }]);
                for (const result of [buffer.prepare(base, mine, head), prepareConflictSave(base, head, mine, { text: mine, conflicts: buffer.list(mine) }, [])]) {
                    buffer.replace(result.conflicts);
                    expect(result.text.split(draft)).toHaveLength(3);
                    expect(buffer.list(result.text)).toHaveLength(1);
                    expect(buffer.project(result.text)).toBe(head);
                    buffer.replace([{ id: 1, from: before.length, to: before.length + draft.length + ending.length, mine: draft + ending, kept: kept + ending, blockId: null }]);
                }
            }
        }
    }
});

test("@core a boundary paragraph survives an adjacent new conflict", () => {
    for (const ending of ["\n", "\r\n"]) {
        for (const boundary of ["start", "end"]) {
            for (const inserted of ["Kept K", "Remote D"]) {
                const before = `Before${ending}${ending}`;
                const after = `${ending}${ending}Other`;
                const kept = "Kept K";
                const draft = "Draft M";
                const base = before + kept + after;
                const mine = before + draft + after + " local";
                const head = boundary === "start"
                    ? before + inserted + ending + ending + kept + after + " remote"
                    : before + kept + ending + ending + inserted + after + " remote";
                const left = before + inserted + ending + ending + draft + after + " local";
                const right = before + draft + ending + ending + inserted + after + " local";
                const buffer = new ConflictBuffer();
                buffer.replace([{ id: 1, from: before.length, to: before.length + draft.length + ending.length, mine: draft + ending, kept: kept + ending, blockId: null }]);
                const result = buffer.prepare(base, mine, head);
                buffer.replace(result.conflicts);
                if (inserted === kept) expect([left, right]).toContain(result.text);
                else expect(result.text).toBe(boundary === "start" ? left : right);
                expect(result.conflicts).toHaveLength(2);
                expect(buffer.project(result.text)).toBe(head);
                expect(buffer.isPaused()).toBe(false);
            }
        }
    }
});

test("@core conflict reconciliation preserves private-use characters in the note", () => {
    const marker = "\uE0000_0\uE001";
    const before = `Before ${marker}\n\n`;
    const kept = "Kept K";
    const after = "\n\nOther";
    const draft = "Draft M";
    const base = before + kept + after;
    const mine = before + draft + after + " local";
    const head = before + kept + "\n\n" + kept + after + " remote";
    const buffer = new ConflictBuffer();
    buffer.replace([{ id: 1, from: before.length, to: before.length + draft.length + 1, mine: draft + "\n", kept: kept + "\n", blockId: null }]);
    const result = buffer.prepare(base, mine, head);
    buffer.replace(result.conflicts);
    expect([before + kept + "\n\n" + draft + after + " local", before + draft + "\n\n" + kept + after + " local"]).toContain(result.text);
    expect(result.conflicts).toHaveLength(2);
    expect(buffer.project(result.text)).toBe(head);
});

test("@core a collapsed conflict range pauses projection", () => {
    const buffer = new ConflictBuffer();
    const first = buffer.prepare("Old\nNext\n", "Mine\nNext\n", "Theirs\nNext\n");
    buffer.replace(first.conflicts);
    const region = buffer.list(first.text)[0]!;
    const text = edit(buffer, first.text, [{ from: region.from, to: region.to, insert: "" }]);
    expect(buffer.isPaused()).toBe(true);
    expect(() => buffer.project(text)).toThrow(UntrackedConflictError);
});

test("@core equal conflict text stays at its returned positions", () => {
    const buffer = new ConflictBuffer();
    const result = buffer.prepare(
        "Anchor\n\nFirst\n\nMiddle\n\nSecond\n\nEnd\n",
        "Anchor\n\nMine\n\nMiddle\n\nMine\n\nEnd\n",
        "Anchor\n\nTheirs\n\nMiddle\n\nTheirs\n\nEnd\n",
    );
    buffer.replace(result.conflicts);
    expect(result.text).toBe("Anchor\n\nMine\n\nMiddle\n\nMine\n\nEnd\n");
    expect(buffer.list(result.text)).toHaveLength(2);
    expect(buffer.project(result.text)).toBe("Anchor\n\nTheirs\n\nMiddle\n\nTheirs\n\nEnd\n");
});

test("@core unresolved conflicts remain open when text converges", () => {
    const buffer = new ConflictBuffer();
    const first = buffer.prepare("Old\nOther\n", "Mine\nOther\n", "Theirs\nOther\n");
    buffer.replace(first.conflicts);
    const unrelated = buffer.prepare("Theirs\nOther\n", first.text, "Theirs\nUpdated\n");
    buffer.replace(unrelated.conflicts);
    expect(unrelated.text).toBe("Mine\nUpdated\n");
    expect(buffer.project(unrelated.text)).toBe("Theirs\nUpdated\n");
    const changed = buffer.prepare("Theirs\nUpdated\n", unrelated.text, "Newest\nUpdated\n");
    buffer.replace(changed.conflicts);
    expect(buffer.project(changed.text)).toBe("Newest\nUpdated\n");
    const converged = buffer.prepare("Newest\nUpdated\n", changed.text, "Mine\nUpdated\n");
    expect(converged.text).toBe("Mine\nUpdated\n");
    expect(converged.conflicts).toHaveLength(1);
});

test("editing a loaded conflict's kept paragraph preserves its separate draft", () => {
    const buffer = new ConflictBuffer();
    const source = "Crow sails\n";
    buffer.replace([{ id: 1, from: 0, to: 11, kept: source, mine: "Crow flies", blockId: null, mineInDocument: false }]);
    const edited = edit(buffer, source, [{ from: 10, to: 10, insert: " north" }]);
    expect(edited).toBe("Crow sails north\n");
    expect(buffer.isPaused()).toBe(false);
    expect(buffer.project(edited)).toBe(edited);
    expect(buffer.list(edited)[0]).toMatchObject({ mine: "Crow flies", mineInDocument: false });
    expect(buffer.resolve(1, "theirs", edited)).toEqual([]);
});

test("a loaded conflict remains separate through a remote merge", () => {
    const buffer = new ConflictBuffer();
    const source = "Crow sails\nMap\n";
    buffer.replace([{ id: 1, from: 0, to: 11, kept: "Crow sails\n", mine: "Crow flies", blockId: null, mineInDocument: false }]);
    const edited = edit(buffer, source, [{ from: 10, to: 10, insert: " north" }]);
    const result = buffer.prepare(source, edited, "Crow sails\nNew Map\n");
    buffer.replace(result.conflicts);
    expect(result.text).toBe("Crow sails north\nNew Map\n");
    expect(buffer.project(result.text)).toBe(result.text);
    expect(buffer.list(result.text)[0]).toMatchObject({ mine: "Crow flies", mineInDocument: false });
});

test("@core splitting and rejoining inside a loaded conflict preserves its draft and text", () => {
    for (const position of [2, 10]) {
        const buffer = new ConflictBuffer();
        const source = "Crow sails\nMap stays\n";
        buffer.replace([{ id: 1, from: 0, to: 11, kept: "Crow sails\n", mine: "Crow flies", blockId: null, mineInDocument: false }]);
        const split = edit(buffer, source, [{ from: position, to: position, insert: "\n" }]);
        expect(buffer.isPaused()).toBe(false);
        expect(buffer.project(split)).toBe(split);
        expect(buffer.list(split)[0]).toMatchObject({ from: 0, to: 12, mine: "Crow flies" });
        const joined = edit(buffer, split, [{ from: position, to: position + 1, insert: "" }]);
        expect(buffer.isPaused()).toBe(false);
        expect(joined).toBe(source);
        expect(buffer.project(joined)).toBe(source);
        expect(buffer.list(joined)[0]).toMatchObject({ from: 0, to: 11, mine: "Crow flies" });
    }
});

test("@core edits crossing either edge of a loaded conflict keep saving available", () => {
    for (const change of [{ from: 5, to: 7, insert: "" }, { from: 16, to: 18, insert: "" }]) {
        const buffer = new ConflictBuffer();
        const source = "Above\nCrow sails\nMap stays\n";
        buffer.replace([{ id: 1, from: 6, to: 17, kept: "Crow sails\n", mine: "Crow flies", blockId: null, mineInDocument: false }]);
        const text = edit(buffer, source, [change]);
        expect(text).toBe(source.slice(0, change.from) + source.slice(change.to));
        expect(buffer.isPaused()).toBe(false);
        expect(buffer.list(text)).toEqual([]);
        expect(buffer.project(text)).toBe(text);
    }
});

test("joining a loaded conflict to an ordinary paragraph stops tracking the row", () => {
    const buffer = new ConflictBuffer();
    const source = "Crow sails\nMap stays\n";
    buffer.replace([{ id: 1, from: 0, to: 11, kept: "Crow sails\n", mine: "Crow flies", blockId: null, mineInDocument: false }]);
    const text = edit(buffer, source, [{ from: 10, to: 11, insert: "" }]);
    expect(buffer.isPaused()).toBe(false);
    expect(buffer.list(text)).toEqual([]);
    expect(buffer.project(text)).toBe("Crow sailsMap stays\n");
});

test("joining loaded conflicts stops tracking both rows", () => {
    const buffer = new ConflictBuffer();
    const source = "Crow sails\nMap stays\n";
    buffer.replace([
        { id: 1, from: 0, to: 11, kept: "Crow sails\n", mine: "Crow flies", blockId: null, mineInDocument: false },
        { id: 2, from: 11, to: 21, kept: "Map stays\n", mine: "Map flies", blockId: null, mineInDocument: false },
    ]);
    const text = edit(buffer, source, [{ from: 10, to: 11, insert: "" }]);
    expect(buffer.isPaused()).toBe(false);
    expect(buffer.list(text)).toEqual([]);
    expect(buffer.project(text)).toBe("Crow sailsMap stays\n");
});

test("@core deletion conflicts and CRLF keep their exact stored text", () => {
    const deleted = new ConflictBuffer();
    const first = deleted.prepare("Old\r\nNext\r\n", "Next\r\n", "Theirs\r\nNext\r\n");
    deleted.replace(first.conflicts);
    expect(first.text).toBe("Next\r\n");
    expect(deleted.project(first.text)).toBe("Theirs\r\nNext\r\n");
    const patch = deleted.resolve(deleted.list(first.text)[0]!.id, "theirs", first.text);
    expect(edit(deleted, first.text, patch)).toBe("Theirs\r\nNext\r\n");
});
