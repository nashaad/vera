import { expect, test } from "bun:test";
import { NoteLinks } from "../../../extensions/notes/browser/links.ts";
import type { LinkResolution, NotesApi } from "../../../extensions/notes/browser/api.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { EditorView } from "@codemirror/view";
import { applyRemoteChange } from "../../../packages/notes/src/index.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("link notices appear at the note header outside the scrolling body", async () => {
    const restoreDOM = installDOM();
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        resolveLink: async () => ({ status: "missing" }),
    } as unknown as NotesApi;
    const note = new NoteView(api, "source", { title: "Long note", text: "Crow\n".repeat(500), rev: 1 }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const links = (note as unknown as { links: NoteLinks }).links;
        const status = links.followNotice;
        const body = note.element.querySelector(".notes-note-body")!;
        expect(status.parentElement === note.element).toBe(true);
        expect(body.contains(status)).toBe(false);
        links.follow("missing");
        await settle();
        expect(status.textContent).toBe("Missing link target.");
    } finally {
        note.destroy();
        restoreDOM();
    }
});

test("local edits clear a link notice and pending follow, but remote changes do not", async () => {
    const restoreDOM = installDOM();
    const opened: string[] = [];
    let finish!: (result: LinkResolution) => void;
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        resolveLink: (target: string) => target === "pending"
            ? new Promise<LinkResolution>(resolve => { finish = resolve; })
            : Promise.resolve({ status: "missing" } as const),
    } as unknown as NotesApi;
    const note = new NoteView(api, "source", { title: "Crow", text: "Sails", rev: 1 }, () => {}, new FakeDesktop(), { open: id => opened.push(id) });
    document.body.append(note.element);
    try {
        const links = (note as unknown as { links: NoteLinks }).links;
        const editor = EditorView.findFromDOM(note.element.querySelector(".cm-editor")!)!;
        links.follow("missing");
        await settle();
        expect(links.followNotice.textContent).toBe("Missing link target.");
        applyRemoteChange(editor, [{ from: 0, to: 0, insert: "Remote " }]);
        expect(links.followNotice.textContent).toBe("Missing link target.");
        editor.dispatch({ changes: { from: 0, insert: "Local " } });
        expect(links.followNotice.textContent).toBe("");
        links.follow("pending");
        editor.dispatch({ changes: { from: 0, insert: "More " } });
        finish({ status: "resolved", id: "target", title: "Crow", rev: 1, block_id: null, paragraph: null, text: "Body" });
        await settle();
        expect(links.followNotice.textContent).toBe("");
        expect(opened).toEqual([]);
    } finally { note.destroy(); restoreDOM(); }
});

test("link results appear in a persistent status, replace stale notices, and clear on navigation", async () => {
    const restoreDOM = installDOM();
    const opened: string[] = [];
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        resolveLink: async (target: string) => {
            if (target === "failure") throw new Error("Lookup failed.");
            if (target === "missing") return { status: "missing" };
            if (target === "duplicate") return { status: "ambiguous" };
            return { status: "resolved", id: "target", title: "Crow", rev: 1, block_id: null, paragraph: 0, text: "Body" };
        },
    } as unknown as NotesApi;
    const links = new NoteLinks(api, "source", (id) => opened.push(id), () => {});
    try {
        const status = (links as unknown as { followNotice?: HTMLElement }).followNotice;
        expect(status).toBeDefined();
        if (!status) throw new Error("Missing link status");
        const header = document.createElement("header");
        document.body.append(header, links.backlinks);
        header.append(status);
        expect(status.getAttribute("role")).toBe("status");
        expect(status.hidden).toBe(false);
        expect(status.textContent).toBe("");
        links.follow("missing");
        await settle();
        expect(status.textContent).toBe("Missing link target.");
        expect(status.parentElement).toBe(header);
        links.follow("duplicate");
        await settle();
        expect(status.textContent).toBe("Several notes share the title.");
        links.follow("failure");
        await settle();
        expect(status.textContent).toBe("Lookup failed.");
        links.follow("found");
        expect(status.textContent).toBe("");
        await settle();
        expect(status.textContent).toBe("");
        expect(opened).toEqual(["target"]);
    } finally {
        links.destroy();
        restoreDOM();
    }
});

test("a restored link updates the visible notice when resolution changes", async () => {
    const restoreDOM = installDOM();
    let restored = false;
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        resolveLink: async () => restored
            ? { status: "missing" }
            : { status: "deleted", id: "other", title: "Crow", block_id: "abc123", rev: 5 },
        restoreBlock: async () => { restored = true; },
    } as unknown as NotesApi;
    const links = new NoteLinks(api, "source", () => {}, () => {});
    document.body.append(links.followNotice, links.backlinks);
    try {
        links.follow("Crow#^abc123");
        await settle();
        const button = links.followNotice.querySelector("button");
        expect(button?.textContent).toBe("Restore");
        button?.click();
        await settle();
        expect(links.followNotice.textContent).toBe("Missing link target.");
    } finally {
        links.destroy();
        restoreDOM();
    }
});

test("an edit during restore does not recreate a cleared notice", async () => {
    const restoreDOM = installDOM();
    let finish!: () => void;
    let restored = false;
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        resolveLink: async () => restored
            ? { status: "missing" }
            : { status: "deleted", id: "other", title: "Crow", block_id: "abc123", rev: 5 },
        restoreBlock: () => new Promise<void>(resolve => { finish = () => { restored = true; resolve(); }; }),
    } as unknown as NotesApi;
    const links = new NoteLinks(api, "source", () => {}, () => {});
    document.body.append(links.followNotice, links.backlinks);
    try {
        links.follow("Crow#^abc123");
        await settle();
        links.followNotice.querySelector("button")!.click();
        await settle();
        links.clearFollowNotice();
        finish();
        await settle();
        expect(links.followNotice.textContent).toBe("");
    } finally { links.destroy(); restoreDOM(); }
});

test("a late link result cannot replace the most recent notice or survive disposal", async () => {
    const restoreDOM = installDOM();
    const pending: Array<(value: LinkResolution) => void> = [];
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        resolveLink: () => new Promise(resolve => pending.push(resolve)),
    } as unknown as NotesApi;
    const links = new NoteLinks(api, "source", () => {}, () => {});
    try {
        const status = (links as unknown as { followNotice?: HTMLElement }).followNotice;
        expect(status).toBeDefined();
        if (!status) throw new Error("Missing link status");
        document.body.append(status, links.backlinks);
        links.follow("first");
        links.follow("second");
        pending[1]!({ status: "ambiguous" });
        await settle();
        pending[0]!({ status: "missing" });
        await settle();
        expect(status.textContent).toBe("Several notes share the title.");
        links.follow("third");
        links.destroy();
        pending[2]!({ status: "missing" });
        await settle();
        expect(status.isConnected).toBe(false);
    } finally {
        links.destroy();
        restoreDOM();
    }
});
