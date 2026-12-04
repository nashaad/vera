import { UntrackedConflictError } from "../../../extensions/notes/browser/conflict-buffer.ts";
import { prepareConflictSave } from "../../../extensions/notes/browser/conflict-save.ts";
import { expect, test } from "bun:test";
import { insertNewline } from "@codemirror/commands";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { SaveLoop } from "../../../extensions/notes/browser/save-loop.ts";
import type { NoteTextChange, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

function saved(patch: readonly NoteTextChange[]): SaveNoteResult {
    return {
        rev: 2,
        merged: true,
        patch,
        conflicts: [],
        ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
        broken_links: [],
        broken_links_total: 0,
    };
}

function replace(text: string, from: number, to: number, insert: string): string {
    return text.slice(0, from) + insert + text.slice(to);
}

for (const separator of ["\n", "\r\n"] as const) {
    const label = separator === "\n" ? "LF" : "CRLF";
    for (const position of ["before", "at", "after"] as const) {
        test(`@core a ${label} save maps a server patch ${position} an Enter`, async () => {
            const restore = installDOM();
            const initial = `abcd${separator}ef`;
            const buffer = new EditorBuffer(document.body, initial, () => {}, undefined, [], { source: true });
            let finish: ((result: SaveNoteResult) => void) | undefined;
            let sent = "";
            const saver = new SaveLoop({
                rev: 1,
                text: "previous version",
                buffer,
                save: (_rev, text) => {
                    sent = text;
                    return new Promise(resolve => { finish = resolve; });
                },
                setTimer: () => 0 as unknown as ReturnType<typeof setTimeout>,
                clearTimer: () => {},
                onStatus: () => {},
                onConflicts: () => {},
            });
            try {
                buffer.view.dispatch({ selection: { anchor: 2 } });
                const pending = saver.saveForPoll();
                expect(sent).toBe(initial);
                expect(finish).toBeDefined();
                expect(insertNewline(buffer.view)).toBe(true);
                expect(buffer.getText()).toBe(`ab${separator}cd${separator}ef`);
                const offset = position === "before" ? 1 : position === "at" ? 2 : initial.length;
                const patch = [{ from: offset, to: offset, insert: "!" }];
                finish!(saved(patch));
                expect(await pending).toBe(true);
                const expected = position === "before" ? `a!b${separator}cd${separator}ef`
                    : position === "at" ? `ab${separator}!cd${separator}ef`
                    : `ab${separator}cd${separator}ef!`;
                expect(buffer.getText()).toBe(expected);
                expect(saver.snapshot()).toEqual({ rev: 2, text: replace(initial, offset, offset, "!") });
            } finally {
                saver.stop();
                buffer.destroy();
                restore();
            }
        });
    }

    test(`${label} paste and a multiline server patch preserve source text`, () => {
        const restore = installDOM();
        const initial = `left${separator}right`;
        const buffer = new EditorBuffer(document.body, initial, () => {}, undefined, [], { source: true });
        try {
            buffer.beginSave();
            buffer.view.dispatch({
                changes: { from: 4, insert: `A${separator}B${separator}C` },
                userEvent: "input.paste",
            });
            expect(buffer.getText()).toBe(`leftA${separator}B${separator}C${separator}right`);
            buffer.applyPatch([{ from: initial.length, to: initial.length, insert: `${separator}srv${separator}end` }]);
            expect(buffer.getText()).toBe(`leftA${separator}B${separator}C${separator}right${separator}srv${separator}end`);
        } finally {
            buffer.destroy();
            restore();
        }
    });

    test(`${label} save preserves a server patch with mixed line endings`, () => {
        const restore = installDOM();
        const initial = `one${separator}two`;
        const buffer = new EditorBuffer(document.body, initial, () => {}, undefined, [], { source: true });
        try {
            buffer.view.dispatch({ selection: { anchor: 3 } });
            buffer.beginSave();
            expect(insertNewline(buffer.view)).toBe(true);
            const insert = separator === "\n" ? "\r\nserver\nend" : "\nserver\r\nend";
            buffer.applyPatch([{ from: initial.length, to: initial.length, insert }]);
            expect(buffer.getText()).toBe(`one${separator}${separator}two${insert}`);
            expect(buffer.view.state.lineBreak).toBe("\n");
        } finally {
            buffer.destroy();
            restore();
        }
    });

    test(`${label} deletion across two line breaks maps multiple server patches`, () => {
        const restore = installDOM();
        const initial = `aa${separator}bb${separator}cc${separator}dd`;
        const buffer = new EditorBuffer(document.body, initial, () => {}, undefined, [], { source: true });
        try {
            buffer.beginSave();
            buffer.view.dispatch({ changes: { from: 1, to: 7 } });
            expect(buffer.getText()).toBe(`ac${separator}dd`);
            buffer.applyPatch([
                { from: 0, to: 0, insert: `S${separator}T${separator}` },
                { from: initial.length, to: initial.length, insert: "!" },
            ]);
            expect(buffer.getText()).toBe(`S${separator}T${separator}ac${separator}dd!`);
        } finally {
            buffer.destroy();
            restore();
        }
    });

    test(`${label} two Enter commands stay mapped through a save`, () => {
        const restore = installDOM();
        const initial = `one${separator}two`;
        const buffer = new EditorBuffer(document.body, initial, () => {}, undefined, [], { source: true });
        try {
            buffer.view.dispatch({ selection: { anchor: 3 } });
            buffer.beginSave();
            expect(insertNewline(buffer.view)).toBe(true);
            expect(insertNewline(buffer.view)).toBe(true);
            expect(buffer.getText()).toBe(`one${separator}${separator}${separator}two`);
            buffer.applyPatch([{ from: initial.length, to: initial.length, insert: "!" }]);
            expect(buffer.getText()).toBe(`one${separator}${separator}${separator}two!`);
        } finally {
            buffer.destroy();
            restore();
        }
    });
}

test("a mixed-ending note retains existing endings and uses LF for Enter", () => {
    const restore = installDOM();
    const initial = "one\r\ntwo\nthree";
    const buffer = new EditorBuffer(document.body, initial, () => {}, undefined, [], { source: true });
    try {
        expect(buffer.getText()).toBe(initial);
        expect(buffer.view.state.lineBreak).toBe("\n");
        buffer.view.dispatch({ selection: { anchor: buffer.view.state.doc.line(2).to } });
        buffer.beginSave();
        expect(insertNewline(buffer.view)).toBe(true);
        expect(buffer.getText()).toBe("one\r\ntwo\n\nthree");
        buffer.applyPatch([{ from: initial.length, to: initial.length, insert: "\r\nserver\nend" }]);
        expect(buffer.getText()).toBe("one\r\ntwo\n\nthree\r\nserver\nend");
    } finally {
        buffer.destroy();
        restore();
    }
});

function documentLength(text: string, separator: string): number {
    return text.split(separator).join("\n").length;
}

function sourceOffset(text: string, position: number, separator: string): number {
    let offset = 0;
    for (let index = 0; index < position; index++) {
        offset += text.startsWith(separator, offset) ? separator.length : 1;
    }
    return offset;
}

for (const separator of ["\n", "\r\n"] as const) {
    const label = separator === "\n" ? "LF" : "CRLF";
    test(`seeded ${label} local edits and server patches match a string model`, () => {
        const restore = installDOM();
        let seed = 0x719a2f83;
        const next = (limit: number): number => {
            seed ^= seed << 13;
            seed ^= seed >>> 17;
            seed ^= seed << 5;
            return (seed >>> 0) % limit;
        };
        const piece = (): string => ["", "a", "xy", "Z", separator, `${separator}b`, `${separator}${separator}`][next(7)]!;
        const marker = "@SERVER@";
        try {
            for (let run = 0; run < 300; run++) {
                const initial = `lead${separator}${piece()}L${marker}R${piece()}${separator}tail`;
                const serverStart = initial.indexOf(marker);
                const relativeFrom = next(marker.length + 1);
                const relativeTo = relativeFrom + next(marker.length - relativeFrom + 1);
                const serverInsert = `${piece()}${piece()}`;
                const patch = [{ from: serverStart + relativeFrom, to: serverStart + relativeTo, insert: serverInsert }];
                const buffer = new EditorBuffer(document.body, initial, () => {}, undefined, [], { source: true });
                try {
                    buffer.beginSave();
                    let model = initial;
                    const edits = 1 + next(5);
                    for (let edit = 0; edit < edits; edit++) {
                        const anchor = model.indexOf(marker);
                        const left = next(2) === 0;
                        const start = left ? 0 : anchor + marker.length + 1;
                        const end = left ? anchor - 1 : model.length;
                        const startDoc = documentLength(model.slice(0, start), separator);
                        const endDoc = documentLength(model.slice(0, end), separator);
                        const from = startDoc + next(endDoc - startDoc + 1);
                        const to = from + next(Math.min(5, endDoc - from) + 1);
                        const insert = `${piece()}${piece()}`;
                        const sourceFrom = sourceOffset(model, from, separator);
                        const sourceTo = sourceOffset(model, to, separator);
                        model = replace(model, sourceFrom, sourceTo, insert);
                        buffer.view.dispatch({ changes: { from, to, insert } });
                        expect(buffer.getText(), `${label} run ${run} edit ${edit}`).toBe(model);
                    }
                    const anchor = model.indexOf(marker);
                    const expected = replace(model, anchor + relativeFrom, anchor + relativeTo, serverInsert);
                    buffer.applyPatch(patch);
                    expect(buffer.getText(), `${label} run ${run} server patch`).toBe(expected);
                } finally {
                    buffer.destroy();
                }
            }
        } finally {
            restore();
        }
    });
}

test("@core save rebasing keeps insertions outside new CRLF and surrogate pairs", () => {
    for (const { base, saved, from, expected } of [
        { base: "one\ntwo", saved: "one\r\ntwo", from: 3, expected: "one!\r\ntwo" },
        { base: "one\ntwo", saved: "one\r\ntwo", from: 4, expected: "one\r\n!two" },
        { base: "a🦉b", saved: "a🦜b", from: 1, expected: "a!🦜b" },
        { base: "a🦉b", saved: "a🦜b", from: 3, expected: "a🦜!b" },
    ]) {
        const current = base.slice(0, from) + "!" + base.slice(from);
        const result = prepareConflictSave(base, saved, current, { text: base, conflicts: [] }, [], { from, to: from, insert: "!" });
        expect(result).toEqual({ text: expected, conflicts: [] });
    }
});

test("@core save rebasing rejects ambiguous insertions inside text pairs", () => {
    for (const { base, saved, from } of [
        { base: "a🦉b", saved: "a🦜b", from: 2 },
        { base: "one\r\ntwo", saved: "one\ntwo", from: 4 },
    ]) {
        const current = base.slice(0, from) + "!" + base.slice(from);
        expect(() => prepareConflictSave(base, saved, current, { text: base, conflicts: [] }, [], { from, to: from, insert: "!" }))
            .toThrow(UntrackedConflictError);
    }
});
