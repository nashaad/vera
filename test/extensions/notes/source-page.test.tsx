import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { mount, CONFLICT_NOTICE } from "../../../extensions/notes-source/browser/main.ts";

const settle = async () => { for (let i = 0; i < 50; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

test("@core source page validates query and sends no request for a bad ID", async () => {
    const restore = installDOM();
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error("unexpected"); }) as unknown as typeof fetch;
    try {
        const root = document.createElement("div");
        document.body.append(root);
        window.history.replaceState(null, "", "?note=bad");
        const close = mount(root, { api: "/api/" });
        await settle();
        expect(root.textContent).toBe("No valid note was selected. Open a note from Notes.");
        expect(calls).toBe(0);
        close();
    } finally { globalThis.fetch = original; restore(); }
});

test("@core source page keeps images and paragraph links as raw text", async () => {
    const restore = installDOM();
    const original = globalThis.fetch;
    const text = [
        "Crow's chart ^treasure",
        "",
        "![Crow](images/crow.png)",
        "![[images/crow.png]]",
        "![[Crow#^treasure]]",
        "[[Crow#^treasure]]",
        "",
    ].join("\n");
    const requests: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
        const name = String(url).split("/").pop()!;
        requests.push(name);
        if (name === "read") return Response.json({ rev: 1, title: "Crow", text });
        throw new Error(`Unexpected request: ${name}`);
    }) as typeof fetch;
    let close: (() => void) | undefined;
    try {
        window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
        const root = document.createElement("div");
        document.body.append(root);
        close = mount(root, { api: "/api/" });
        await settle();
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        expect(editor.state.sliceDoc()).toBe(text);
        expect(Array.from(editor.contentDOM.querySelectorAll(".cm-line"), line => line.textContent).join("\n")).toBe(text);
        expect(root.querySelector("img, a, .cm-note-block-widget, .cm-note-link")).toBeNull();

        const link = "[[Crow#^treasure]]";
        editor.posAtCoords = () => text.lastIndexOf(link) + 2;
        for (const modifiers of [{ metaKey: true }, { ctrlKey: true }]) {
            const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...modifiers });
            editor.contentDOM.dispatchEvent(click);
            expect(click.defaultPrevented).toBe(false);
        }
        const contextmenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        editor.contentDOM.dispatchEvent(contextmenu);
        await settle();
        expect(contextmenu.defaultPrevented).toBe(false);
        expect(root.textContent).not.toContain("Copy link to paragraph");
        expect(requests).toEqual(["read"]);
        expect(editor.state.sliceDoc()).toBe(text);
    } finally {
        close?.();
        await settle();
        globalThis.fetch = original;
        restore();
    }
});

test("@core source page displays the conflict notice returned by a save", async () => {
    const restore = installDOM();
    const original = globalThis.fetch;
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    globalThis.fetch = (async (url: string | URL | Request) => {
        const name = String(url).split("/").pop();
        if (name === "read") return Response.json({ rev: 1, title: "Crow", text: "Original\n" });
        if (name === "save") return Response.json({ rev: 3, patch: [{ from: 0, to: 4, insert: "Theirs" }], conflicts: [{ id: 1 }], merged: true, ids: {} });
        throw new Error(`Unexpected request: ${name}`);
    }) as typeof fetch;
    let close: (() => void) | undefined;
    try {
        window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
        const root = document.createElement("div");
        document.body.append(root);
        close = mount(root, { api: "/api/" });
        await settle();
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 0, to: 8, insert: "Mine" } });
        root.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
        await settle();
        expect(root.textContent).toContain(CONFLICT_NOTICE);
        expect(editor.state.doc.toString()).toBe("Theirs\n");
    } finally {
        close?.();
        await settle();
        globalThis.fetch = original;
        if (previousWindow) Object.defineProperty(globalThis, "Window", previousWindow); else Reflect.deleteProperty(globalThis, "Window");
        restore();
    }
});
