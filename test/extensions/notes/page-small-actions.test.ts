import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { type NotesApi } from "../../../extensions/notes/browser/api.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function waitFor(check: () => boolean, timeout = 2000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (!check()) {
        if (Date.now() > deadline) throw new Error("Timed out waiting for Notes");
        await Bun.sleep(5);
    }
}

function paste(target: HTMLElement, text: string, image = true, html = ""): Event {
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    const file = { kind: "file", type: "image/png" };
    Object.defineProperty(event, "clipboardData", { value: {
        files: image ? [file] : [],
        items: image ? [file] : [],
        types: [...(text ? ["text/plain"] : []), ...(html ? ["text/html"] : []), ...(image ? ["Files"] : [])],
        getData: (kind: string) => kind === "text/plain" ? text : kind === "text/html" ? html : "",
    } });
    target.dispatchEvent(event);
    return event;
}

test("image-only paste reports the upload workflow while text and mixed paste still work", async () => {
    const restore = installDOM();
    const api = { backlinks: async () => ({ backlinks: [], next_cursor: null }) } as unknown as NotesApi;
    const note = new NoteView(api, "one", { rev: 1, title: "Chart", text: "" }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    try {
        const content = note.element.querySelector<HTMLElement>(".cm-content")!;
        const status = note.element.querySelector<HTMLElement>(".notes-status")!;
        expect(paste(content, "").defaultPrevented).toBe(true);
        expect(status.textContent).toBe("Images can't be pasted yet. Use Upload to add an image.");
        expect(note.text()).toBe("");
        paste(content, "Mixed text", true);
        expect(note.text()).toBe("Mixed text");
        paste(content, " only text", false);
        expect(note.text()).toBe("Mixed text only text");
        status.textContent = "Saved";
        paste(content, "", true, "<p>Words beside an image</p><img src='x'>");
        expect(status.textContent).not.toContain("Images can't be pasted");
    } finally {
        note.destroy();
        restore();
    }
});

test("this page's rename shows its stored title without replacing newer typing", async () => {
    const directory = mkdtempSync(join(tmpdir(), "notes-local-rename-"));
    const store = NotesStore.open(join(directory, "notes.db"));
    const original = store.create({ title: "Chart", text: "crow", author: "person" });
    const restore = installDOM();
    const pending: Array<() => void> = [];
    const api = {
        backlinks: async () => ({ backlinks: [], next_cursor: null }),
        rename: (id: string, title: string) => new Promise(resolve => {
            pending.push(() => { store.rename(id, title); resolve({}); });
        }),
    } as unknown as NotesApi;
    const note = new NoteView(api, original.id, { rev: 1, title: "Chart", text: "crow" }, () => {}, new FakeDesktop());
    document.body.append(note.element);
    const title = note.element.querySelector<HTMLInputElement>(".notes-title")!;
    const change = (value: string, focused = false) => {
        title.focus();
        title.value = value;
        title.dispatchEvent(new window.Event("input", { bubbles: true }));
        if (!focused) title.blur();
        title.dispatchEvent(new window.Event("change", { bubbles: true }));
    };
    try {
        change("  Harbor  ");
        await waitFor(() => pending.length === 1);
        pending.shift()!();
        await waitFor(() => store.read(original.id)?.title === "Harbor");
        await waitFor(() => title.value === "Harbor");

        change("   ");
        await waitFor(() => pending.length === 1);
        pending.shift()!();
        await waitFor(() => title.value === "Untitled note");
        expect(store.read(original.id)?.title).toBe("Untitled note");

        change("  Atlas  ", true);
        await waitFor(() => pending.length === 1);
        pending.shift()!();
        await waitFor(() => title.value === "Atlas");
        expect(document.activeElement).toBe(title);

        change("  New  ");
        await waitFor(() => pending.length === 1);
        title.focus();
        title.value = "  Newer title  ";
        title.dispatchEvent(new window.Event("input", { bubbles: true }));
        pending.shift()!();
        await waitFor(() => pending.length === 1);
        expect(title.value).toBe("  Newer title  ");
        pending.shift()!();
        await waitFor(() => store.read(original.id)?.title === "Newer title");
        expect(title.value).toBe("  Newer title  ");
        title.blur();
        title.dispatchEvent(new window.Event("change", { bubbles: true }));
        await waitFor(() => title.value === "Newer title");
    } finally {
        note.destroy();
        restore();
        store.close();
        rmSync(directory, { recursive: true, force: true });
    }
}, 15_000);

test("refused New note and row navigation repeat the oversized save reason", async () => {
    const directory = mkdtempSync(join(tmpdir(), "notes-size-navigation-"));
    const store = NotesStore.open(join(directory, "notes.db"));
    const first = store.create({ title: "First", text: "crow", author: "person", now: 2 });
    const second = store.create({ title: "Second", text: "chart", author: "person", now: 1 });
    const restore = installDOM();
    const originalFetch = globalThis.fetch;
    let creates = 0;
    let reads = 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (name === "library") return Response.json([]);
        if (name === "discover") return Response.json(store.discover(body));
        if (name === "read") {
            reads++;
            const doc = store.read(body.id)!;
            return Response.json({ title: doc.title, text: doc.text, rev: doc.headRev });
        }
        if (name === "save") {
            try {
                return Response.json(store.save({ id: body.id, baseRev: body.base_rev, text: body.text, author: "person" }));
            } catch (error) {
                return Response.json({ error: (error as Error).message }, { status: 400 });
            }
        }
        if (name === "create") {
            creates++;
            const created = store.create({ title: body.title, text: body.text, author: "person" });
            return Response.json({ id: created.id });
        }
        if (name === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (name === "editors") return Response.json({ pages: [], nextOffset: null });
        if (name === "editor-default") return Response.json({ editor: null });
        if (name === "backlinks") return Response.json({ backlinks: [], next_cursor: null });
        if (name === "head") return Response.json(store.headState(body.id));
        throw new Error(`Unexpected route ${name}`);
    }) as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await waitFor(() => root.querySelectorAll(".notes-row").length === 2);
        const row = (title: string) => Array.from(root.querySelectorAll<HTMLButtonElement>(".notes-row")).find(item => item.textContent?.includes(title))!;
        row("First").click();
        await waitFor(() => root.querySelector(".cm-editor") !== null);
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 4, insert: "x".repeat(1024 * 1024) } });
        const error = root.querySelector<HTMLElement>("p.notes-error[role='alert']")!;
        const reason = "Save failed: this note is over the 1 MiB limit. Shorten it to save.";
        const create = {
            click(): void {
                root.querySelector<HTMLButtonElement>(".notes-new-note")!.click();
                Array.from(root.querySelectorAll<HTMLButtonElement>("[role=menuitem]")).find(item => item.textContent === "New note")!.click();
            },
        };
        await waitFor(() => root.querySelector(".notes-status")?.textContent === reason, 5000);
        expect(error.hidden).toBe(true);
        create.click();
        await waitFor(() => !error.hidden && (error.textContent ?? "").includes(reason), 15_000);
        expect(creates).toBe(0);
        expect(root.querySelector<HTMLInputElement>(".notes-title")?.value).toBe("First");
        error.hidden = true;
        row("Second").click();
        await waitFor(() => !error.hidden && (error.textContent ?? "").includes(reason), 15_000);
        expect(reads).toBe(1);
        expect(editor.state.doc.length).toBe(1024 * 1024 + 4);
        expect(store.read(first.id)?.text).toBe("crow");
        expect(store.read(second.id)?.text).toBe("chart");
        editor.dispatch({ changes: { from: 4, to: editor.state.doc.length } });
        row("Second").click();
        await waitFor(() => root.querySelector<HTMLInputElement>(".notes-title")?.value === "Second");
        expect(reads).toBe(2);
        expect(error.hidden).toBe(true);
    } finally {
        stop();
        await Bun.sleep(100);
        globalThis.fetch = originalFetch;
        restore();
        store.close();
        rmSync(directory, { recursive: true, force: true });
    }
}, 45_000);
