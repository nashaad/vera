import { expect, test } from "bun:test";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

class Clock {
    time = 0;
    private next = 0;
    private tasks = new Map<number, { at: number; run: () => void }>();
    now = () => this.time;
    setTimer = (run: () => void, delay: number): ReturnType<typeof setTimeout> => {
        const id = ++this.next;
        this.tasks.set(id, { at: this.time + delay, run });
        return id as unknown as ReturnType<typeof setTimeout>;
    };
    clearTimer = (id: ReturnType<typeof setTimeout>) => { this.tasks.delete(id as unknown as number); };
    async tick(): Promise<void> {
        this.time += 1000;
        for (const [id, task] of this.tasks) {
            if (task.at <= this.time) {
                this.tasks.delete(id);
                task.run();
            }
        }
        for (let i = 0; i < 30; i++) await Promise.resolve();
    }
}

async function withPage(text: string, run: (page: {
    store: NotesStore; id: string; note: NoteView; editor: EditorView; clock: Clock;
}) => Promise<void>, delayChanges?: (result: ReturnType<NotesStore["changes"]>) => Promise<ReturnType<NotesStore["changes"]>>): Promise<void> {
    const restoreDOM = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-page-live-"));
    let store: NotesStore | undefined;
    let note: NoteView | undefined;
    try {
        store = NotesStore.open(join(root, "notes.db"));
        const db = store;
        const created = db.create({ title: "Chart", text, author: "person" });
        const api = {
            head: async (id: string) => db.headState(id),
            changes: async (id: string, from: number) => {
                const result = db.changes(id, from);
                return delayChanges ? delayChanges(result) : result;
            },
            save: async (id: string, baseRev: number, value: string) => db.save({ id, baseRev, text: value, author: "person" }),
            imageUrl: (id: string, path: string, version: number) => `https://example.test/image?${new URLSearchParams({ id, path, version: String(version) })}`,
            rename: async (id: string, title: string) => db.rename(id, title),
            history: async (id: string, before?: number) => {
                const page = db.history(id, { before });
                return { revisions: page.revisions, next_before: page.nextBefore };
            },
            revision: async (id: string, rev: number) => ({ text: db.revision(id, rev) }),
            restore: async (id: string, rev: number) => db.restore({ id, rev, author: "person" }),
            read: async (id: string) => {
                const current = db.read(id)!;
                return { rev: current.headRev, title: current.title, text: current.text };
            },
        } as unknown as NotesApi;
        const clock = new Clock();
        note = new NoteView(api, created.id, { title: created.title, text, rev: created.headRev }, () => {}, new FakeDesktop(), { pollTiming: clock });
        document.body.append(note.element);
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!);
        if (!editor) throw new Error("Editor not found");
        await run({ store: db, id: created.id, note, editor, clock });
    } finally {
        note?.destroy();
        store?.close();
        rmSync(root, { recursive: true, force: true });
        restoreDOM();
    }
}

for (const choice of ["Keep theirs", "Use mine"] as const) {
    test(`@core joined conflicts resolve with ${choice}`, async () => {
        const base = "first crow\n\nsecond crow\n";
        const theirs = "first raven\n\nsecond raven\n";
        await withPage(base, async ({ store, id, note, editor, clock }) => {
            editor.dispatch({ changes: [
                { from: 0, to: 10, insert: "first pirate" },
                { from: 12, to: 23, insert: "second pirate" },
            ] });
            store.save({ id, baseRev: 1, text: theirs, author: "agent:deck" });
            await clock.tick();
            expect(note.element.querySelectorAll(".notes-conflict")).toHaveLength(2);
            const current = editor.state.doc.toString();
            const separator = current.indexOf("\n\n");
            editor.dispatch({ changes: { from: separator, to: separator + 2, insert: " " } });
            const joined = editor.state.doc.toString();
            expect(note.element.querySelectorAll(".notes-conflict")).toHaveLength(1);
            expect(await note.flush()).toBe(false);
            expect(store.read(id)!.text).toBe(theirs);
            const buttons = Array.from(note.element.querySelectorAll(".notes-conflict button"));
            expect(buttons.map(button => button.textContent)).toEqual(["Keep theirs", "Use mine"]);
            (buttons.find(button => button.textContent === choice) as HTMLButtonElement).click();
            expect(note.element.querySelectorAll(".notes-conflict")).toHaveLength(0);
            expect(await note.flush()).toBe(true);
            const expected = choice === "Keep theirs" ? theirs : joined;
            expect(editor.state.doc.toString()).toBe(expected);
            expect(store.read(id)!.text).toBe(expected);
        });
    });
}

test("@core an edit spanning a conflict boundary pauses saves and keeps the draft", async () => {
    await withPage("Old\nNext\n", async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: { from: 0, to: 3, insert: "Mine" } });
        store.save({ id, baseRev: 1, text: "Theirs\nNext\n", author: "agent:deck" });
        await clock.tick();
        expect(note.element.querySelectorAll(".notes-conflict")).toHaveLength(1);
        editor.dispatch({ changes: { from: 2, to: 7, insert: "joined" } });
        const draft = editor.state.doc.toString();
        expect(note.element.querySelector(".notes-status")?.textContent).toContain("Saving and live updates paused");
        expect(await note.flush()).toBe(false);
        expect(editor.state.doc.toString()).toBe(draft);
        expect(store.read(id)!.text).toBe("Theirs\nNext\n");
        expect(store.head(id)).toBe(2);
    });
});

test("@core an edit beyond joined conflict boundaries pauses without saving the draft", async () => {
    const base = "Before\n\nA ^a\n\nB ^b\n\nAfter\n";
    const theirs = "Before\n\nheadA ^a\n\nheadB ^b\n\nAfter\n";
    await withPage(base, async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: [
            { from: base.indexOf("A ^a"), to: base.indexOf("A ^a") + 1, insert: "mineA" },
            { from: base.indexOf("B ^b"), to: base.indexOf("B ^b") + 1, insert: "mineB" },
        ] });
        store.save({ id, baseRev: 1, text: theirs, author: "agent:deck" });
        await clock.tick();
        expect(note.element.querySelectorAll(".notes-conflict")).toHaveLength(2);
        const current = editor.state.doc.toString();
        editor.dispatch({ changes: { from: 0, to: current.indexOf("After") + "After".length, insert: "entirely new" } });
        const draft = editor.state.doc.toString();
        expect(note.element.querySelector(".notes-status")?.textContent).toContain("Saving and live updates paused");
        expect(await note.flush()).toBe(false);
        expect(editor.state.doc.toString()).toBe(draft);
        expect(store.read(id)!.text).toBe(theirs);
        expect(store.head(id)).toBe(2);
    });
});

for (const choice of ["Keep theirs", "Use mine"] as const) {
    test(`@core repeated-paragraph conflicts resolve with ${choice}`, async () => {
        await withPage("same\nsame\nlast\n", async ({ store, id, note, editor, clock }) => {
            editor.dispatch({ changes: { from: 0, to: 4, insert: "mine" } });
            store.save({ id, baseRev: 1, text: "theirs\nsame\nlast\n", author: "agent:deck" });
            await clock.tick();
            expect(editor.state.doc.toString()).toBe("mine\nsame\nlast\n");
            expect(note.element.querySelector(".notes-status")?.textContent).not.toContain("Saving and live updates paused");
            expect(note.element.querySelectorAll(".notes-conflict")).toHaveLength(1);
            expect(await note.flush()).toBe(false);
            expect(store.read(id)!.text).toBe("theirs\nsame\nlast\n");
            const buttons = Array.from(note.element.querySelectorAll(".notes-conflict button"));
            (buttons.find(button => button.textContent === choice) as HTMLButtonElement).click();
            expect(await note.flush()).toBe(true);
            const expected = choice === "Keep theirs" ? "theirs\nsame\nlast\n" : "mine\nsame\nlast\n";
            expect(editor.state.doc.toString()).toBe(expected);
            expect(store.read(id)!.text).toBe(expected);
        });
    });
}

test("@core a hidden Notes pane stops polling until it is shown", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
    let observer: TestObserver | undefined;
    class TestObserver {
        target: Element | undefined;
        disconnected = false;
        constructor(private readonly callback: IntersectionObserverCallback) { observer = this; }
        observe(target: Element): void { this.target = target; }
        disconnect(): void { this.disconnected = true; }
        show(visible: boolean): void {
            this.callback([{ target: this.target!, isIntersecting: visible } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        }
    }
    Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value: TestObserver });
    try {
        await withPage("crow\n", async ({ store, id, editor, clock }) => {
            expect(observer!.target).toBe(document.documentElement);
            let geometryVisible = true;
            document.documentElement.getBoundingClientRect = () => ({
                width: geometryVisible ? 800 : 0,
                height: geometryVisible ? 600 : 0,
            }) as DOMRect;
            let heads = 0;
            const head = store.headState.bind(store);
            store.headState = (noteId) => { heads++; return head(noteId); };
            observer!.show(true);
            geometryVisible = false;
            store.save({ id, baseRev: 1, text: "raven\n", author: "agent:deck" });
            await clock.tick();
            expect(heads).toBe(0);
            expect(editor.state.doc.toString()).toBe("crow\n");
            geometryVisible = true;
            observer!.show(false);
            observer!.show(true);
            await clock.tick();
            expect(heads).toBe(1);
            expect(editor.state.doc.toString()).toBe("raven\n");
            observer!.show(false);
            await clock.tick();
            expect(heads).toBe(1);
            observer!.show(true);
            await clock.tick();
            expect(heads).toBe(2);
        });
        expect(observer!.disconnected).toBe(true);
    } finally {
        if (original === undefined) delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
        else Object.defineProperty(globalThis, "IntersectionObserver", original);
    }
});

test("live polling refreshes image links when only the image changes", async () => {
    const text = "Chart\n\n![map](map.png)\n";
    await withPage(text, async ({ store, id, note, clock }) => {
        const before = note.element.querySelector<HTMLImageElement>(".notes-image img");
        expect(before?.src).toContain("version=0");
        const item = { id: "img_map", hash: "map-hash", mime: "image/png", size: 1 };
        const result = store.saveWithImages(
            { id, baseRev: 1, text, author: "person" },
            [{ path: "map.png", item: item.id }],
            "chart.md",
            [item],
        );
        expect(result.rev).toBe(1);
        expect(store.headState(id)).toEqual({ rev: 1, image_version: 1 });
        await clock.tick();
        expect(note.element.querySelector<HTMLImageElement>(".notes-image img")?.src).toContain("version=1");
        expect(store.read(id)?.text).toBe(text);
    });
});

test("@core delayed polling result does not overwrite a completed save", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("crow\n\ntreasure\n", async ({ store, id, note, editor, clock }) => {
            store.save({ id, baseRev: 1, text: "crow\n\ngold\n", author: "agent:deck" });
            await clock.tick();
            editor.dispatch({ changes: { from: 4, insert: " sails" } });
            expect(await note.flush()).toBe(true);
            expect(store.read(id)!.text).toBe("crow sails\n\ngold\n");
            release!();
            for (let i = 0; i < 30; i++) await Promise.resolve();
            expect(editor.state.doc.toString()).toBe("crow sails\n\ngold\n");
            expect(store.read(id)!.text).toBe("crow sails\n\ngold\n");
            expect(note.element.querySelectorAll(".notes-conflict")).toHaveLength(0);
        }, async result => { await gate; return result; });
    } finally {
        release?.();
    }
});

test("@core remote edit merges with typing, preserves cursor and undo, and marks only remote text", async () => {
    const base = "crow sails\n\ntreasure map\n";
    await withPage(base, async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: { from: 10, insert: " north" }, selection: { anchor: 16 } });
        store.save({ id, baseRev: 1, text: "crow sails\n\ngolden map\n", author: "agent:deck" });
        await clock.tick();
        expect(editor.state.doc.toString()).toBe("crow sails north\n\ngolden map\n");
        expect(editor.state.selection.main.head).toBe(16);
        expect(note.element.querySelector(".notes-remote-label")?.textContent).toBe("agent, rev 2");
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe("crow sails north\n\ngolden map\n");
        expect(note.element.querySelectorAll(".notes-remote-label")).toHaveLength(1);
        expect(undo(editor)).toBe(true);
        expect(editor.state.doc.toString()).toBe("crow sails\n\ngolden map\n");
        expect(await note.flush()).toBe(true);
        expect(store.read(id)!.text).toBe("crow sails\n\ngolden map\n");
        expect(note.element.querySelectorAll(".notes-remote-label")).toHaveLength(1);
        const pos = editor.state.doc.toString().indexOf("golden");
        editor.dispatch({ changes: { from: pos, insert: "new " } });
        expect(note.element.querySelectorAll(".notes-remote-label")).toHaveLength(0);
        expect(await note.flush()).toBe(true);
        expect(note.element.querySelectorAll(".notes-remote-label")).toHaveLength(0);
    });
});
