import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { mount } from "../../../extensions/notes-source/browser/main.ts";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("source autosaves after the 800ms idle delay", async () => {
    const restore = installDOM();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    const previousFetch = globalThis.fetch;
    const saves: unknown[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const name = String(url).split("/").pop();
        if (name === "read") return Response.json({ rev: 1, title: "Crow", text: "crow" });
        if (name === "head") return Response.json({ rev: 1 });
        if (name === "save") {
            saves.push(JSON.parse(String(init?.body)));
            return Response.json({ rev: 2, patch: null, conflicts: [], ids: {}, merged: false });
        }
        throw new Error("unexpected request");
    }) as typeof fetch;
    let close: (() => void) | undefined;
    try {
        window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
        const root = document.createElement("div"); document.body.append(root);
        close = mount(root, { api: "/api/" });
        await wait(20);
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 4, insert: "s" } });
        await wait(400);
        expect(saves).toHaveLength(0);
        await wait(500);
        expect(saves).toEqual([{ id: "note_01ARZ3NDEKTSV4RRFFQ69G5FAV", base_rev: 1, text: "crows" }]);
    } finally {
        close?.(); await wait(10); globalThis.fetch = previousFetch;
        if (previousWindow) Object.defineProperty(globalThis, "Window", previousWindow); else Reflect.deleteProperty(globalThis, "Window");
        restore();
    }
});

test("source flushes an unsaved edit when its page is unmounted", async () => {
    const restore = installDOM();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    const previousFetch = globalThis.fetch;
    const saves: unknown[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const name = String(url).split("/").pop();
        if (name === "read") return Response.json({ rev: 1, title: "Crow", text: "crow" });
        if (name === "save") {
            saves.push(JSON.parse(String(init?.body)));
            return Response.json({ rev: 2, patch: null, conflicts: [], ids: {}, merged: false });
        }
        throw new Error(`Unexpected request: ${name}`);
    }) as typeof fetch;
    let close: (() => void) | undefined;
    try {
        window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
        const root = document.createElement("div");
        document.body.append(root);
        close = mount(root, { api: "/api/" });
        await wait(20);
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 4, insert: "s" } });
        close();
        close = undefined;
        await wait(20);
        expect(saves).toEqual([{ id: "note_01ARZ3NDEKTSV4RRFFQ69G5FAV", base_rev: 1, text: "crows" }]);
    } finally {
        close?.();
        await wait(10);
        globalThis.fetch = previousFetch;
        if (previousWindow) Object.defineProperty(globalThis, "Window", previousWindow); else Reflect.deleteProperty(globalThis, "Window");
        restore();
    }
});
