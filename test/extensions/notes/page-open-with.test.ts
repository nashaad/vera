import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

const NOTE_ID = "note_01ARZ3NDEKTSV4RRFFQ69G5FAV";

async function waitFor(check: () => boolean): Promise<void> {
    for (let i = 0; i < 100; i++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for Notes");
}

function click(label: string): void {
    const button = Array.from(document.querySelectorAll("button")).find(item => item.textContent === label || item.querySelector(".notes-row-title")?.textContent === label);
    if (!button) throw new Error(`Missing button ${label}`);
    button.click();
}

test("Notes opens an editor after flushing and applies its saved default", async () => {
    const restore = installDOM();
    const originalWindow = globalThis.Window;
    globalThis.Window = window.Window;
    const original = globalThis.fetch;
    const desktop = new FakeDesktop();
    const calls: string[] = [];
    const targets: unknown[] = [];
    let preference: unknown = null;
    let text = "crow";
    let failSave = false;
    let failOpen = false;
    let missing = false;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        const name = url.pathname.slice(1);
        calls.push(name);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        if (name === "list") return Response.json({ notes: [{ id: NOTE_ID, title: "Chart", updatedAt: 1 }], next_cursor: null });
        if (name === "read") return Response.json({ rev: 1, title: "Chart", text });
        if (name === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (name === "editors") return Response.json({ pages: missing ? [] : [{ extensionId: "crow.editor", pageId: "edit", title: "Source" }], nextOffset: null });
        if (name === "editor-default") {
            if (init?.method === "POST") preference = body;
            return Response.json({ editor: preference });
        }
        if (name === "save") {
            if (failSave) return Response.json({ error: "disk full" }, { status: 500 });
            text = body.text;
            return Response.json({ rev: 2, patch: null, conflicts: [] });
        }
        throw new Error(`Unexpected route ${name}`);
    }) as typeof fetch;
    Object.assign(desktop, { openPage: async (target: unknown) => { calls.push("open"); targets.push(target); return !failOpen; } });
    const root = document.createElement("div");
    document.body.append(root);
    let stop = mount(root, { api: "http://localhost/", desktop });
    try {
        await waitFor(() => root.textContent?.includes("Chart") === true);
        click("Chart");
        await waitFor(() => root.querySelector(".cm-editor") !== null && !root.querySelector<HTMLButtonElement>(".notes-editor-picker > button")?.disabled);
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 4, insert: " sails" } });
        click("Open with");
        expect(root.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe("Vera editor");
        root.querySelector(".notes-editor-menu")!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        expect(root.querySelector<HTMLElement>(".notes-editor-menu")?.hidden).toBe(true);
        click("Open with");
        click("Source");
        await waitFor(() => targets.length === 1);
        expect(calls.indexOf("save")).toBeLessThan(calls.indexOf("open"));
        expect(targets[0]).toEqual({ extensionId: "crow.editor", pageId: "edit", query: { note: NOTE_ID } });
        click("Open with");
        await waitFor(() => root.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent === "Source");
        click("Make this the default");
        await waitFor(() => preference !== null);
        stop();
        await new Promise(resolve => setTimeout(resolve, 10));
        root.replaceChildren();
        stop = mount(root, { api: "http://localhost/", desktop });
        await waitFor(() => root.textContent?.includes("Chart") === true);
        click("Chart");
        await waitFor(() => targets.length === 2);
        expect(targets[1]).toEqual(targets[0]);
        await waitFor(() => !root.querySelector<HTMLButtonElement>(".notes-editor-picker > button")?.disabled);
        click("Open with");
        click("Vera editor");
        failOpen = true;
        click("Open with");
        click("Source");
        await waitFor(() => root.textContent?.includes("Could not open the editor") === true);
        click("Open with");
        expect(root.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe("Vera editor");
        const activeEditor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        activeEditor.dispatch({ changes: { from: activeEditor.state.doc.length, insert: " north" } });
        failSave = true;
        const before = targets.length;
        click("Open with");
        click("Source");
        await waitFor(() => root.textContent?.includes("Save failed: disk full") === true);
        expect(targets).toHaveLength(before);
        expect(activeEditor.state.doc.toString()).toBe("crow sails north");
        failSave = false;
        stop();
        await new Promise(resolve => setTimeout(resolve, 10));
        missing = true;
        root.replaceChildren();
        stop = mount(root, { api: "http://localhost/", desktop });
        await waitFor(() => root.textContent?.includes("Chart") === true);
        click("Chart");
        await waitFor(() => root.textContent?.includes("is unavailable. Using Vera editor") === true);
        expect(preference).toEqual({ extensionId: "crow.editor", pageId: "edit" });
        click("Open with");
        expect(root.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe("Vera editor");
    } finally {
        stop();
        await new Promise(resolve => setTimeout(resolve, 10));
        globalThis.fetch = original;
        globalThis.Window = originalWindow;
        restore();
    }
});

test("Notes lists and opens editors when the default preference cannot be read", async () => {
    const restore = installDOM();
    const originalWindow = globalThis.Window;
    globalThis.Window = window.Window;
    const original = globalThis.fetch;
    const desktop = new FakeDesktop();
    const targets: unknown[] = [];
    Object.assign(desktop, { openPage: async (target: unknown) => { targets.push(target); return true; } });
    let preference = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
        const name = new URL(String(input)).pathname.slice(1);
        if (name === "list") return Response.json({ notes: [{ id: NOTE_ID, title: "Chart", updatedAt: 1 }], next_cursor: null });
        if (name === "read") return Response.json({ rev: 1, title: "Chart", text: "crow" });
        if (name === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (name === "editors") return Response.json({ pages: [{ extensionId: "crow.editor", pageId: "edit", title: "Source" }], nextOffset: null });
        if (name === "editor-default") {
            if (preference === 0) return new Response("unreadable", { status: 500 });
            if (preference === 1) return new Response("{", { status: 200 });
            return Response.json({ editor: { extensionId: "crow.editor" } });
        }
        throw new Error(`Unexpected route ${name}`);
    }) as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    let stop: (() => void) | undefined;
    try {
        for (preference = 0; preference < 3; preference++) {
            stop = mount(root, { api: "http://localhost/", desktop });
            await waitFor(() => root.textContent?.includes("Chart") === true);
            click("Chart");
            await waitFor(() => root.querySelector(".cm-editor") !== null && !root.querySelector<HTMLButtonElement>(".notes-editor-picker > button")?.disabled);
            click("Open with");
            expect(root.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toBe("Vera editor");
            expect(root.textContent).not.toContain("Could not read the default editor");
            click("Source");
            await waitFor(() => targets.length === preference + 1);
            expect(targets.at(-1)).toEqual({ extensionId: "crow.editor", pageId: "edit", query: { note: NOTE_ID } });
            stop();
            stop = undefined;
            await new Promise(resolve => setTimeout(resolve, 10));
            root.replaceChildren();
        }
    } finally {
        stop?.();
        await new Promise(resolve => setTimeout(resolve, 10));
        globalThis.fetch = original;
        globalThis.Window = originalWindow;
        restore();
    }
});

test("editor discovery rejects oversized pages and nonprogressing offsets", async () => {
    const original = globalThis.fetch;
    try {
        const api = new NotesApi("http://localhost/");
        globalThis.fetch = (async () => Response.json({ pages: Array.from({ length: 101 }, () => ({})), nextOffset: null })) as unknown as typeof fetch;
        await expect(api.editors()).rejects.toThrow("Invalid editor list");
        globalThis.fetch = (async () => Response.json({ pages: [], nextOffset: 0 })) as unknown as typeof fetch;
        await expect(api.editors()).rejects.toThrow("Invalid or oversized editor list");
    } finally {
        globalThis.fetch = original;
    }
});
