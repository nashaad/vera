import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { LINK_INDEX_EXPORT_MESSAGE } from "../../../extensions/notes/block-frontmatter.ts";
import { NotesRequestError, type NotesApi } from "../../../extensions/notes/browser/api.ts";
import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { SaveLoop } from "../../../extensions/notes/browser/save-loop.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { parseWikiLinks } from "../../../extensions/notes/store/link-parse.ts";
import type { NoteConflict, NoteTextChange, SaveNoteResult } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

interface PendingSave {
    readonly rev: number;
    readonly text: string;
    readonly resolve: (result: SaveNoteResult) => void;
}

function success(rev: number, patch: readonly NoteTextChange[] | null = null, conflicts: readonly NoteConflict[] = []): SaveNoteResult {
    return {
        rev, merged: patch !== null, patch, conflicts, broken_links: [], broken_links_total: 0,
        ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] },
    };
}

async function settle(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
}

describe("Notes page editor saves", () => {
    let restoreDOM: () => void;
    let buffer: EditorBuffer | undefined;

    beforeEach(() => {
        restoreDOM = installDOM();
    });

    afterEach(() => {
        buffer?.destroy();
        buffer = undefined;
        restoreDOM();
    });

    test("@core the page keeps the draft and shows the save refusal for the platform", async () => {
        let message = "note text exceeds the 1 MiB limit (1048576 bytes)";
        const api = { save: async () => { throw new Error(message); } } as unknown as NotesApi;
        const note = new NoteView(api, "note_1", { rev: 1, title: "Chart", text: "Crow" }, () => {}, new FakeDesktop());
        document.body.append(note.element);
        try {
            const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
            editor.dispatch({ changes: { from: 4, insert: " sails" } });
            Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
            expect(await note.flush()).toBe(false);
            expect(note.element.querySelector(".notes-status")?.textContent).toBe("Save failed: this note is over the 1 MiB limit. Shorten it to save.");
            expect(note.text()).toBe("Crow sails");
            message = "permission denied.";
            Object.defineProperty(navigator, "platform", { configurable: true, value: "Linux x86_64" });
            expect(await note.flush()).toBe(false);
            expect(note.element.querySelector(".notes-status")?.textContent).toBe("Save failed: permission denied. Press Ctrl+S to retry.");
            expect(note.text()).toBe("Crow sails");
        } finally {
            note.destroy();
        }
    });

    test("export failures show only the existing save error", async () => {
        const api = {} as NotesApi;
        const desktop = new FakeDesktop();
        desktop.saveFile = async () => { throw new Error("private transfer reason"); };
        const note = new NoteView(api, "note_1", { rev: 1, title: "Chart", text: "Friday" }, () => {}, desktop);
        document.body.append(note.element);
        try {
            const button = [...note.element.querySelectorAll("button")].find(element => element.textContent === "Export");
            expect(button).toBeDefined();
            button!.click();
            await settle();
            expect(note.element.querySelector(".notes-status")?.textContent).toBe("This file could not be saved.");
        } finally {
            note.destroy();
        }
    });

    test("export reports when the link index is not ready", async () => {
        const api = { checkExport: async () => { throw new NotesRequestError(LINK_INDEX_EXPORT_MESSAGE); } } as unknown as NotesApi;
        const desktop = new FakeDesktop();
        desktop.saveFile = async (_name, prepare) => { await prepare(); return "saved"; };
        const note = new NoteView(api, "note_1", { rev: 1, title: "Chart", text: "Friday" }, () => {}, desktop);
        document.body.append(note.element);
        try {
            const button = [...note.element.querySelectorAll("button")].find(element => element.textContent === "Export");
            button!.click();
            for (let attempt = 0; attempt < 30 && note.element.querySelector(".notes-status")?.textContent !== LINK_INDEX_EXPORT_MESSAGE; attempt++) await settle();
            expect(note.element.querySelector(".notes-status")?.textContent).toBe(LINK_INDEX_EXPORT_MESSAGE);
        } finally {
            note.destroy();
        }
    });

    test("@core Cmd+S saves immediately and shows returned conflict text", async () => {
        const calls: Array<{ rev: number; text: string }> = [];
        const conflict: NoteConflict = {
            id: 1, doc: "note_1", rev: 2, at: 0, blockId: "paragraph", kept: "Monday", base: "Friday", mine: "Friday with toast",
            suggested: null, author: "user", state: "open", createdAt: 1,
        };
        const api = {
            save: async (_id: string, rev: number, text: string) => {
                calls.push({ rev, text });
                return success(2, [{ from: 0, to: text.length, insert: "Monday" }], [conflict]);
            },
        } as unknown as NotesApi;
        const note = new NoteView(api, "note_1", { rev: 1, title: "Chart", text: "Friday" }, () => {}, new FakeDesktop());
        document.body.append(note.element);
        try {
            const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!);
            expect(editor).not.toBeNull();
            editor!.dispatch({ changes: { from: 6, insert: " with toast" } });
            const event = new window.KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true });
            editor!.contentDOM.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
            expect(calls).toEqual([{ rev: 1, text: "Friday with toast" }]);
            for (let attempt = 0; attempt < 100 && note.element.querySelector(".notes-conflict-box") === null; attempt++) await settle();
            const boxes = Array.from(note.element.querySelectorAll(".notes-conflict-box"));
            expect(boxes).toHaveLength(1);
            expect(boxes[0]!.textContent).toContain("Friday with toast");
            expect(boxes[0]!.textContent).toContain("Friday");
            expect((note.element.querySelector(".notes-notice") as HTMLElement).hidden).toBe(true);
        } finally {
            note.destroy();
        }
    });

    test("a link uses the platform modifier without intercepting macOS Control-click", async () => {
        const opened: Array<[string, number | null]> = [];
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            resolveLink: async (target: string) => {
                expect(target).toBe("Chart#^abc123");
                return { status: "resolved", id: "note_2", title: "Chart", rev: 1, block_id: "abc123", paragraph: 3, text: "North" };
            },
        } as unknown as NotesApi;
        const note = new NoteView(api, "note_1", { rev: 1, title: "Crow", text: "[[Chart#^abc123]]" }, () => {}, new FakeDesktop(),
            { open: (id, paragraph) => opened.push([id, paragraph]) });
        document.body.append(note.element);
        try {
            const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
            editor.posAtCoords = () => 5;
            const cases = [
                { platform: "MacIntel", metaKey: true, ctrlKey: false, follows: true },
                { platform: "MacIntel", metaKey: false, ctrlKey: true, follows: false },
                { platform: "MacIntel", metaKey: true, ctrlKey: true, follows: false },
                { platform: "Linux x86_64", metaKey: false, ctrlKey: true, follows: true },
                { platform: "Linux x86_64", metaKey: true, ctrlKey: false, follows: false },
                { platform: "Win32", metaKey: false, ctrlKey: true, follows: true },
                { platform: "Win32", metaKey: true, ctrlKey: false, follows: false },
            ];
            let followed = 0;
            for (const item of cases) {
                Object.defineProperty(navigator, "platform", { configurable: true, value: item.platform });
                const click = new window.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: item.metaKey, ctrlKey: item.ctrlKey });
                editor.contentDOM.dispatchEvent(click);
                await settle();
                if (item.follows) followed++;
                expect(click.defaultPrevented).toBe(item.follows);
                expect(opened).toHaveLength(followed);
            }
            expect(opened).toEqual([["note_2", 3], ["note_2", 3], ["note_2", 3]]);
            Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
            const menu = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, ctrlKey: true });
            editor.contentDOM.dispatchEvent(menu);
            expect(menu.defaultPrevented).toBe(true);
            expect(note.element.querySelector('.notes-context-menu [role="menuitem"]')?.textContent).toBe("Copy link to paragraph");
        } finally { note.destroy(); }
    });

    test("copy link flushes edits and maps the block ID patch over later typing", async () => {
        let finish: ((result: { block_id: string; rev: number; patch: readonly NoteTextChange[] | null }) => void) | undefined;
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            save: async (_id: string, rev: number) => success(rev + 1),
            read: async () => ({ rev: 3, title: "Crow", text: "Sails ^abc123" }),
            blockId: (_id: string, rev: number, paragraph: number) => {
                expect([rev, paragraph]).toEqual([2, 0]);
                return new Promise(resolve => { finish = resolve; });
            },
        } as unknown as NotesApi;
        const note = new NoteView(api, "note_1", { rev: 1, title: "Crow", text: "Sail" }, () => {}, new FakeDesktop());
        document.body.append(note.element);
        try {
            const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
            editor.dispatch({ changes: { from: 4, insert: "s" } });
            editor.posAtCoords = () => 0;
            editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
            for (let attempt = 0; attempt < 100 && finish === undefined; attempt++) await settle();
            expect(finish).toBeDefined();
            editor.dispatch({ changes: { from: 0, insert: "The " } });
            finish!({ block_id: "abc123", rev: 3, patch: [{ from: 5, to: 5, insert: " ^abc123" }] });
            await settle();
            await settle();
            expect(editor.state.doc.toString()).toBe("The Sails ^abc123");
            expect(copied).toEqual(["[[Crow#^abc123]]"]);
        } finally {
            note.destroy();
        }
    });

    test("copy link follows the unchanged paragraph when other text changes during save", async () => {
        let finish: ((result: SaveNoteResult) => void) | undefined;
        const requested: Array<[number, number]> = [];
        let saveCount = 0;
        let copied = "";
        Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { copied = value; } } });
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            read: async () => ({ rev: 4, title: "Crow", text: "Intro\nTarget ^abc123\nOther!" }),
            save: async () => {
                saveCount++;
                return saveCount === 1 ? new Promise(resolve => { finish = resolve; }) : success(3);
            },
            blockId: async (_id: string, rev: number, paragraph: number) => {
                requested.push([rev, paragraph]);
                return { block_id: "abc123", rev: 4, patch: [{ from: 12, to: 12, insert: " ^abc123" }] };
            },
        } as unknown as NotesApi;
        const note = new NoteView(api, "note_1", { rev: 1, title: "Crow", text: "Target\nOther" }, () => {}, new FakeDesktop());
        document.body.append(note.element);
        try {
            const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
            editor.dispatch({ changes: { from: editor.state.doc.length, insert: "!" } });
            editor.posAtCoords = () => 1;
            editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
            await settle();
            expect(finish).toBeDefined();
            editor.dispatch({ changes: { from: 0, insert: "Intro\n" } });
            finish!(success(2));
            for (let attempt = 0; attempt < 100 && note.element.querySelector(".notes-status")?.textContent !== "Link copied."; attempt++) await settle();
            expect(requested).toEqual([[3, 1]]);
            expect(note.text()).toBe("Intro\nTarget ^abc123\nOther!");
            expect(note.element.querySelector(".notes-status")?.textContent).toBe("Link copied.");
            expect(copied).toBe("[[Crow#^abc123]]");
        } finally {
            note.destroy();
        }
    });

    test("@core restores the open note without losing typing made during the request", async () => {
        let finish: ((result: { rev: number; patch: readonly NoteTextChange[] | null }) => void) | undefined;
        const restored: Array<[string, number | null]> = [];
        const saves: Array<{ rev: number; text: string }> = [];
        let exists = false;
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            resolveLink: async () => exists
                ? { status: "resolved", id: "note_1", title: "Crow", rev: 4, block_id: "abc123", paragraph: 0, text: "Recovered ^abc123" }
                : { status: "deleted", id: "note_1", title: "Crow", block_id: "abc123", rev: 2 },
            restoreBlock: (id: string, block: string, rev?: number) => {
                expect([id, block, rev]).toEqual(["note_1", "abc123", 3]);
                return new Promise(resolve => { finish = resolve; });
            },
            save: async (_id: string, rev: number, text: string) => {
                saves.push({ rev, text });
                return success(rev + 1);
            },
        } as unknown as NotesApi;
        const note = new NoteView(api, "note_1", { rev: 3, title: "Crow", text: "[[Crow#^abc123]]\nAfter\n" },
            () => {}, new FakeDesktop(), { restored: (id, paragraph) => restored.push([id, paragraph]) });
        document.body.append(note.element);
        try {
            const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
            editor.posAtCoords = () => 5;
            editor.contentDOM.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
            await settle();
            (Array.from(note.element.querySelectorAll("button")).find(button => button.textContent === "Restore") as HTMLButtonElement).click();
            await settle();
            await settle();
            expect(finish).toBeDefined();
            editor.dispatch({ changes: { from: editor.state.doc.length, insert: "!" } });
            exists = true;
            finish!({ rev: 4, patch: [{ from: 0, to: 0, insert: "Recovered ^abc123\n" }] });
            await settle();
            await settle();
            await settle();
            const text = "Recovered ^abc123\n[[Crow#^abc123]]\nAfter\n!";
            expect(note.text()).toBe(text);
            expect(restored).toEqual([["note_1", 0]]);
            expect(await note.flush()).toBe(true);
            expect(saves).toEqual([{ rev: 4, text }]);
        } finally {
            note.destroy();
        }
    });

    test("@core maps a returned patch over edits typed during the save, retaining undo", async () => {
        const parent = document.createElement("div");
        document.body.append(parent);
        let changed = (): void => {};
        buffer = new EditorBuffer(parent, "north\r\nsouth\r\n", () => changed());
        const calls: PendingSave[] = [];
        const loop = new SaveLoop({
            rev: 1,
            text: buffer.getText(),
            buffer,
            save: (rev, text) => new Promise(resolve => calls.push({ rev, text, resolve })),
            setTimer: () => 1 as unknown as ReturnType<typeof setTimeout>,
            clearTimer: () => {},
            onStatus: () => {},
            onConflicts: () => {},
        });
        changed = () => loop.changed();
        buffer.view.dispatch({ changes: { from: 0, insert: "The " } });
        const first = loop.saveNow();
        buffer.view.dispatch({ changes: { from: buffer.view.state.doc.line(2).to, insert: "!" } });
        const selection = buffer.view.state.selection.main.head;
        calls[0]!.resolve(success(2, [{ from: 4, to: 9, insert: "NORTH" }]));
        for (let attempt = 0; attempt < 100 && calls.length < 2; attempt++) await settle();
        expect(buffer.getText()).toBe("The NORTH\r\nsouth!\r\n");
        expect(buffer.view.state.selection.main.head).toBe(selection);
        expect(calls).toHaveLength(2);
        expect(calls[1]!.rev).toBe(2);
        expect(calls[1]!.text).toBe("The NORTH\r\nsouth!\r\n");
        calls[1]!.resolve(success(3));
        expect(await first).toBe(true);
        expect(undo(buffer.view)).toBe(true);
        expect(buffer.getText()).toBe("The NORTH\r\nsouth\r\n");
    });
});

test("copied paragraph links escape titles and resolve against the store", async () => {
    const restoreDOM = installDOM();
    const store = NotesStore.open(":memory:");
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { copied.push(value); } } });
    try {
        for (const [title, escaped] of [["C# notes", "C\\# notes"], ["Harbor] chart", "Harbor\\] chart"]] as const) {
            const created = store.create({ title, text: "Sails north", author: "person" });
            const api = {
                backlinks: async () => ({ backlinks: [], next_cursor: null }),
                read: async (id: string) => {
                    const current = store.read(id)!;
                    return { rev: current.headRev, title: current.title, text: current.text };
                },
                blockId: async (id: string, baseRev: number, paragraph: number) => {
                    const result = store.blockId({ id, baseRev, paragraph, author: "person" });
                    return { block_id: result.blockId, rev: result.rev, patch: result.patch };
                },
            } as unknown as NotesApi;
            const note = new NoteView(api, created.id, { rev: 1, title, text: created.text }, () => {}, new FakeDesktop());
            document.body.append(note.element);
            try {
                const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
                editor.posAtCoords = () => 0;
                editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
                (note.element.querySelector('.notes-context-menu [role="menuitem"]') as HTMLButtonElement).click();
                for (let attempt = 0; attempt < 100 && copied.length === 0; attempt++) await settle();
                const link = copied.shift();
                expect(link?.startsWith(`[[${escaped}#^`)).toBe(true);
                expect(link).toMatch(/#\^[a-z0-9]{6}\]\]$/);
                const parsed = parseWikiLinks(link!);
                expect(parsed).toHaveLength(1);
                expect(parsed[0]!.title).toBe(title);
                expect(store.resolveLink(parsed[0]!.title, parsed[0]!.blockId)).toMatchObject({ status: "resolved", note: { id: created.id } });
            } finally {
                note.destroy();
            }
        }
    } finally {
        store.close();
        restoreDOM();
    }
});

test("table source navigation decodes cell pipes before resolving", async () => {
    const restoreDOM = installDOM();
    const targets: string[] = [];
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        resolveLink: async (target: string) => { targets.push(target); return { status: "missing" }; },
    } as unknown as NotesApi;
    const text = "| Link |\n| --- |\n| [[Crow\\|label]] |\n| [[Crow\\\\\\|Map]] |";
    const note = new NoteView(api, "note_1", { rev: 1, title: "Chart", text }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
        for (const [start, expected] of [[text.indexOf("Crow"), "Crow|label"], [text.lastIndexOf("Crow"), "Crow\\|Map"]] as const) {
            editor.posAtCoords = () => start + 2;
            editor.contentDOM.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
            await settle();
            expect(targets.at(-1)).toBe(expected);
        }
    } finally { note.destroy(); restoreDOM(); }
});

test("Markdown links are not followed as wiki links", async () => {
    const restoreDOM = installDOM();
    let requests = 0;
    const api = { backlinks: async () => ({ backlinks: [], next_cursor: null }), resolveLink: async () => { requests++; return { status: "missing" }; } } as unknown as NotesApi;
    const note = new NoteView(api, "note_1", { rev: 1, title: "Chart", text: "[[1]](http://x)" }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
        editor.posAtCoords = () => 2;
        const click = new window.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
        editor.contentDOM.dispatchEvent(click);
        await settle();
        expect(click.defaultPrevented).toBe(false);
        expect(requests).toBe(0);
    } finally { note.destroy(); restoreDOM(); }
});
