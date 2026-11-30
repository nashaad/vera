import { expect, test } from "bun:test";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { parseWikiTarget } from "../../../extensions/notes/link-target.ts";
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

interface PageOptions {
    readonly beforeOpen?: (store: NotesStore, id: string) => void;
    readonly open?: (id: string, paragraph: number | null) => void;
    readonly beforeBlockId?: () => Promise<void>;
}

async function withPage(text: string, run: (page: {
    store: NotesStore; id: string; note: NoteView; editor: EditorView; clock: Clock;
}) => Promise<void>, delayChanges?: (result: ReturnType<NotesStore["changes"]>) => Promise<ReturnType<NotesStore["changes"]>>, options: PageOptions = {}): Promise<void> {
    const restoreDOM = installDOM();
    const root = mkdtempSync(join(tmpdir(), "notes-page-live-"));
    let store: NotesStore | undefined;
    let note: NoteView | undefined;
    try {
        store = NotesStore.open(join(root, "notes.db"));
        const db = store;
        const created = db.create({ title: "Chart", text, author: "person" });
        options.beforeOpen?.(db, created.id);
        const api = {
            head: async (id: string) => db.headState(id),
            changes: async (id: string, from: number) => {
                const result = db.changes(id, from);
                return delayChanges ? delayChanges(result) : result;
            },
            save: async (id: string, baseRev: number, value: string) => db.save({ id, baseRev, text: value, author: "person" }),
            backlinks: async (id: string) => {
                const page = db.backlinks(id);
                return { backlinks: page.backlinks.map(link => ({ ...link, block_id: link.blockId, updated_at: link.updatedAt })), next_cursor: null };
            },
            resolveLink: async (target: string) => {
                const match = parseWikiTarget(target);
                if (!match) return { status: "missing" };
                const result = db.resolveLink(match.title, match.blockId);
                if (result.status === "unresolved") return { status: result.reason };
                if (result.status === "deleted") return { status: result.status, id: result.note.id, title: result.note.title, block_id: result.blockId, rev: result.rev };
                return { status: result.status, id: result.note.id, title: result.note.title, rev: result.note.headRev, block_id: result.blockId, paragraph: result.line, text: result.paragraph };
            },
            blockId: async (id: string, baseRev: number, paragraph: number) => {
                await options.beforeBlockId?.();
                const result = db.blockId({ id, baseRev, paragraph, author: "person" });
                return { block_id: result.blockId, rev: result.rev, patch: result.patch };
            },
            restoreBlock: async (id: string, blockId: string, baseRev?: number) => db.restoreBlock({ id, blockId, baseRev, author: "person" }),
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
        note = new NoteView(api, created.id, { title: created.title, text, rev: created.headRev }, () => {}, new FakeDesktop(), { pollTiming: clock, open: options.open });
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

test("wiki images refresh beside paragraph embeds for image-like note titles", async () => {
    const text = "Chart\n\n![[map.png]]\n\n![[Map.png#^anchor]]\n";
    await withPage(text, async ({ store, id, note, clock }) => {
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(note.element.querySelector<HTMLImageElement>(".notes-image img")?.src).toContain("version=0");
        expect(note.element.querySelector(".notes-embed .cm-content")?.textContent).toContain("North ^anchor");
        expect(store.brokenLinks(id).broken_links).toEqual([]);
        const item = { id: "img_map", hash: "map-hash", mime: "image/png", size: 1 };
        store.saveWithImages({ id, baseRev: 1, text, author: "person" }, [{ path: "map.png", item: item.id }], "chart.md", [item]);
        await clock.tick();
        expect(note.element.querySelector<HTMLImageElement>(".notes-image img")?.src).toContain("version=1");
        expect(note.element.querySelector(".notes-embed .cm-content")?.textContent).toContain("North ^anchor");
    }, undefined, { beforeOpen: store => { store.create({ title: "Map.png", text: "North ^anchor", author: "person" }); } });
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

test("live revisions preserve link following, embeds, backlinks and Copy link", async () => {
    let targetId = "";
    let referenceId = "";
    const opened: Array<[string, number | null]> = [];
    await withPage("Earlier", async ({ store, id, note, editor, clock }) => {
        const copied: string[] = [];
        Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        store.save({ id, baseRev: 1, text: "Look [[Crow#^abc123]]\n\n![[Crow#^abc123]]", author: "person" });
        await clock.tick();
        expect(editor.state.doc.toString()).toBe("Look [[Crow#^abc123]]\n\n![[Crow#^abc123]]");
        expect(note.element.querySelector(".notes-embed .cm-content")?.textContent).toContain("North star ^abc123");
        editor.posAtCoords = () => 8;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(opened).toEqual([[targetId, 0]]);
        const backlink = Array.from(note.element.querySelectorAll(".notes-backlinks button"))
            .find(button => button.textContent?.includes("Log"));
        expect(backlink).toBeDefined();
        (backlink as HTMLButtonElement).click();
        expect(opened).toEqual([[targetId, 0], [referenceId, 0]]);
        editor.posAtCoords = () => 0;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        (note.element.querySelector('[role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 60; i++) await Promise.resolve();
        const match = /^\[\[Chart#\^([a-z0-9]{6})\]\]$/.exec(copied[0] ?? "");
        expect(match).not.toBeNull();
        expect(store.resolveLink("Chart", match![1])).toMatchObject({ status: "resolved", line: 0 });
        expect(store.read(id)?.text).toContain(`Look [[Crow#^abc123]] ^${match![1]}`);
    }, undefined, {
        beforeOpen: (store) => {
            targetId = store.create({ title: "Crow", text: "North star ^abc123", author: "person" }).id;
            referenceId = store.create({ title: "Log", text: "See [[Chart]]", author: "person" }).id;
        },
        open: (id, paragraph) => opened.push([id, paragraph]),
    });
});

test("live revisions refresh self-embeds and backlinks", async () => {
    const base = "Before\n\n![[Chart#^anchor]]\n\nOld treasure ^anchor";
    await withPage(base, async ({ store, id, note, editor, clock }) => {
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(note.element.querySelector(".notes-embed .cm-content")?.textContent).toContain("Old treasure");
        expect(note.element.querySelectorAll(".notes-backlink")).toHaveLength(1);
        const changed = "Before\n\n![[Chart#^anchor]]\n\nNew treasure ^anchor\n\n[[Chart]]";
        store.save({ id, baseRev: 1, text: changed, author: "person" });
        await clock.tick();
        expect(editor.state.doc.toString()).toBe(changed);
        expect(note.element.querySelector(".notes-embed .cm-content")?.textContent).toContain("New treasure");
        expect(note.element.querySelectorAll(".notes-backlink")).toHaveLength(2);
        expect(note.element.querySelector(".notes-backlinks")?.textContent).toContain("[[Chart]]");
    });
});

test("Copy link maps the selected paragraph across a live revision", async () => {
    await withPage("First\nSecond\nThird", async ({ store, id, note, editor, clock }) => {
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        editor.posAtCoords = () => 6;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        store.save({ id, baseRev: 1, text: "New\nFirst\nSecond\nThird", author: "person" });
        await clock.tick();
        expect(editor.state.doc.toString()).toBe("New\nFirst\nSecond\nThird");
        (note.element.querySelector('[role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 60; i++) await Promise.resolve();
        const match = /^\[\[Chart#\^([a-z0-9]{6})\]\]$/.exec(copied[0] ?? "");
        expect(match).not.toBeNull();
        expect(store.read(id)?.text).toBe(`New\nFirst\nSecond ^${match![1]}\nThird`);
        expect(store.resolveLink("Chart", match![1])).toMatchObject({ status: "resolved", line: 2 });
    });
});

test("Copy link uses a remotely renamed title after a live revision", async () => {
    await withPage("First\nSecond", async ({ store, id, note, editor, clock }) => {
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        store.rename(id, "New Chart");
        store.save({ id, baseRev: 1, text: "Intro\nFirst\nSecond", author: "person" });
        await clock.tick();
        editor.posAtCoords = () => 6;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        (note.element.querySelector('[role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 60; i++) await Promise.resolve();
        const match = /^\[\[New Chart#\^([a-z0-9]{6})\]\]$/.exec(copied[0] ?? "");
        expect(match).not.toBeNull();
        expect(store.resolveLink("New Chart", match![1])).toMatchObject({ status: "resolved", line: 1 });
        expect((note.element.querySelector(".notes-title") as HTMLInputElement).value).toBe("New Chart");
    });
});

test("@core Copy link preserves typing while a remote revision arrives", async () => {
    let release!: () => void;
    let started = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await withPage("First\nSecond\nThird", async ({ store, id, note, editor, clock }) => {
            const copied: string[] = [];
            Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
            editor.posAtCoords = () => 6;
            editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            (note.element.querySelector('[role="menuitem"]') as HTMLButtonElement).click();
            for (let i = 0; i < 30; i++) await Promise.resolve();
            expect(started).toBe(true);
            store.save({ id, baseRev: 1, text: "New\nFirst\nSecond\nThird", author: "person" });
            editor.dispatch({ changes: { from: editor.state.doc.length, insert: " local" } });
            await clock.tick();
            release();
            for (let i = 0; i < 60; i++) await Promise.resolve();
            const match = /^\[\[Chart#\^([a-z0-9]{6})\]\]$/.exec(copied[0] ?? "");
            expect(match).not.toBeNull();
            expect(editor.state.doc.toString()).toBe(`New\nFirst\nSecond ^${match![1]}\nThird local`);
            expect(await note.flush()).toBe(true);
            expect(store.read(id)?.text).toBe(`New\nFirst\nSecond ^${match![1]}\nThird local`);
        }, undefined, { beforeBlockId: async () => { started = true; await gate; } });
    } finally { release(); }
});

test("Copy link refuses when a live revision changed the chosen paragraph", async () => {
    await withPage("First\nSecond\nThird", async ({ store, id, note, editor, clock }) => {
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        editor.posAtCoords = () => 6;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        store.save({ id, baseRev: 1, text: "First\nChanged\nThird", author: "person" });
        await clock.tick();
        (note.element.querySelector('[role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(copied).toEqual([]);
        expect(note.element.querySelector(".notes-status")?.textContent).toContain("paragraph changed");
        expect(store.read(id)?.text).toBe("First\nChanged\nThird");
    });
});

test("Copy link refuses to proceed while a live conflict is unresolved", async () => {
    let blockRequests = 0;
    await withPage("a\nb\nc\n", async ({ store, id, note, editor, clock }) => {
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        editor.dispatch({ changes: { from: 2, to: 3, insert: "draft" } });
        store.save({ id, baseRev: 1, text: "a\nremote\nc\n", author: "person" });
        await clock.tick();
        expect(note.element.querySelector(".notes-conflict")).not.toBeNull();
        editor.posAtCoords = () => 3;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        (note.element.querySelector('[role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 40; i++) await Promise.resolve();
        expect(blockRequests).toBe(0);
        expect(copied).toEqual([]);
        expect(editor.state.doc.toString()).toContain("draft");
        expect(store.read(id)?.text).toBe("a\nremote\nc\n");
    }, undefined, { beforeBlockId: async () => { blockRequests++; } });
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

test("shared embeds survive unrelated typing and refresh on target revision", async () => {
    let target = "";
    await withPage("Start\n\n![[Crow#^anchor]]\n\n![[Crow#^anchor]]", async ({ store, note, editor, clock }) => {
        let requests = 0;
        const resolve = store.resolveLink.bind(store);
        store.resolveLink = (...args) => { requests++; return resolve(...args); };
        for (let i = 0; i < 30; i++) await Promise.resolve();
        const embeds = Array.from(note.element.querySelectorAll(".notes-embed .cm-editor"));
        expect(embeds).toHaveLength(2);
        expect(requests).toBe(1);
        editor.dispatch({ changes: { from: 0, insert: "Local " } });
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(requests).toBe(1);
        expect(Array.from(note.element.querySelectorAll(".notes-embed .cm-editor"))).toEqual(embeds);
        expect(await note.flush()).toBe(true);
        store.save({ id: target, baseRev: 1, text: "New ^anchor", author: "person" });
        await clock.tick();
        expect(requests).toBe(2);
        expect(Array.from(note.element.querySelectorAll(".notes-embed .cm-content"), el => el.textContent)).toEqual(["New ^anchor", "New ^anchor"]);
    }, undefined, { beforeOpen: store => { target = store.create({ title: "Crow", text: "Old ^anchor", author: "person" }).id; } });
});

test("scroll maps block IDs and server revisions through local edits", async () => {
    await withPage("First\nTarget ^anchor\nLast", async ({ store, id, note, editor, clock }) => {
        editor.dispatch({ changes: { from: 0, insert: "Local\n" } });
        await note.scrollToParagraph(1, "anchor", 1);
        expect(editor.state.selection.main.head).toBe(editor.state.doc.toString().indexOf("Target"));
        store.save({ id, baseRev: 1, text: "Remote\nFirst\nTarget ^anchor\nLast", author: "person" });
        await clock.tick();
        editor.dispatch({ changes: { from: 0, insert: "Draft\n" } });
        await note.scrollToParagraph(1, null, 1);
        expect(editor.state.selection.main.head).toBe(editor.state.doc.toString().indexOf("Target"));
    });
});

test("Copy link escapes titles and the copied link follows", async () => {
    const opened: Array<[string, number | null]> = [];
    await withPage("Treasure", async ({ store, id, note, editor, clock }) => {
        store.rename(id, "C#] chart");
        store.save({ id, baseRev: 1, text: "Treasure!", author: "person" });
        await clock.tick();
        const copied: string[] = [];
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
        Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
        editor.posAtCoords = () => 0;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        (note.element.querySelector('[role="menuitem"]') as HTMLButtonElement).click();
        for (let i = 0; i < 60; i++) await Promise.resolve();
        expect(copied[0]).toMatch(/^\[\[C\\#\\\] chart#\^[a-z0-9]{6}\]\]$/);
        editor.dispatch({ changes: { from: editor.state.doc.length, insert: `\n${copied[0]}` } });
        editor.posAtCoords = () => editor.state.doc.toString().indexOf("[[") + 2;
        editor.contentDOM.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
        for (let i = 0; i < 30; i++) await Promise.resolve();
        expect(opened).toEqual([[id, 0]]);
    }, undefined, { open: (id, paragraph) => opened.push([id, paragraph]) });
});
