import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

const id = "note_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 200; i++) { if (check()) return; await wait(5); }
    throw new Error("Timed out waiting for Notes");
}

test("@core Notes resumes a delayed leaving save through page events", async () => {
    const restore = installDOM();
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    const oldFetch = globalThis.fetch;
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    let rev = 1;
    let text = "crow";
    let reads = 0;
    const saves: Record<string, unknown>[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (name === "library") return Response.json([]);
        if (name === "discover") return Response.json({ notes: [{ id, title: "Chart", updatedAt: 1 }], nextOffset: null, sort: "relevance" });
        if (name === "read") { reads++; return Response.json({ rev, text, title: "Chart" }); }
        if (name === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (name === "editors") return Response.json({ pages: [], nextOffset: null });
        if (name === "editor-default") return Response.json({ editor: null });
        if (name === "head") return Response.json({ rev, title: "Chart", image_version: 0, conflict_version: "0" });
        if (name === "changes") return Response.json({ rev, text, marks: [], revisions: [] });
        if (name === "save") {
            saves.push(body);
            if (saves.length === 1) {
                text = "crow sails"; rev = 2; await delayed;
                return Response.json({ rev: 2, patch: null, conflicts: [], ids: {}, merged: false });
            }
            text = `remote ${body.text}`; rev = 4;
            return Response.json({ rev, patch: [{ from: 0, to: 0, insert: "remote " }], conflicts: [], ids: {}, merged: true });
        }
        throw new Error(`Unexpected route ${name}`);
    }) as typeof fetch;
    const root = document.createElement("div"); document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await until(() => root.querySelector(".notes-row") !== null);
        root.querySelector<HTMLButtonElement>(".notes-row")!.click();
        await until(() => root.querySelector(".cm-editor") !== null);
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 4, insert: " sails" } });
        window.dispatchEvent(new Event("pagehide"));
        await until(() => saves.length === 1);
        editor.dispatch({ changes: { from: 10, insert: " north" } });
        const shown = new Event("pageshow");
        Object.defineProperty(shown, "persisted", { value: true });
        window.dispatchEvent(shown);
        await until(() => reads === 2);
        expect(editor.state.doc.toString()).toBe("crow sails north");
        text = "remote crow sails"; rev = 3;
        release();
        await until(() => saves.length === 2 && editor.state.doc.toString() === "remote crow sails north");
        expect(reads).toBeGreaterThanOrEqual(3);
        expect(saves[1]).toMatchObject({ base_rev: 2, text: "crow sails north" });
        expect(text).toBe("remote crow sails north");
    } finally {
        release(); stop(); await wait(10); globalThis.fetch = oldFetch;
        if (oldWindow) Object.defineProperty(globalThis, "Window", oldWindow); else Reflect.deleteProperty(globalThis, "Window");
        restore();
    }
});
