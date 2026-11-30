import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { CONFLICT_NOTICE, mount } from "../../../extensions/notes-source/browser/main.ts";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function pageEvent(name: string, persisted = false): Event {
    const event = new Event(name);
    Object.defineProperty(event, "persisted", { value: persisted });
    return event;
}

test("@core source resumes a delayed leaving save without replacing later text", async () => {
    const restore = installDOM();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    const previousFetch = globalThis.fetch;
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const began = new Promise<void>(resolve => { started = resolve; });
    let rev = 1;
    let text = "crow";
    const saves: Record<string, unknown>[] = [];
    let reads = 0;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const name = String(url).split("/").pop();
        const body = JSON.parse(String(init?.body));
        if (name === "read") { reads++; return Response.json({ rev, title: "Crow", text }); }
        if (name === "head") return Response.json({ rev, title: "Crow", image_version: 0, conflict_version: "0" });
        if (name === "changes") return Response.json({ rev, text, marks: [], revisions: [] });
        if (name === "save") {
            saves.push(body);
            if (saves.length === 1) {
                text = "crow sails"; rev = 2; started(); await pending;
                return Response.json({ rev: 2, patch: null, conflicts: [], ids: {}, merged: false });
            }
            text = `remote ${body.text}`; rev = 4;
            return Response.json({ rev, patch: [{ from: 0, to: 0, insert: "remote " }], conflicts: [], ids: {}, merged: true });
        }
        throw new Error(`Unexpected request: ${name}`);
    }) as typeof fetch;
    let close: (() => void) | undefined;
    try {
        window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
        const root = document.createElement("div"); document.body.append(root);
        close = mount(root, { api: "/api/" });
        await wait(20);
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 4, insert: " sails" } });
        window.dispatchEvent(pageEvent("pagehide"));
        await began;
        editor.dispatch({ changes: { from: 10, insert: " north" } });
        window.dispatchEvent(pageEvent("pageshow", true));
        await wait(20);
        expect(reads).toBe(2);
        expect(editor.state.doc.toString()).toBe("crow sails north");
        text = "remote crow sails"; rev = 3;
        release();
        await wait(950);
        expect(reads).toBeGreaterThanOrEqual(3);
        expect(saves).toHaveLength(2);
        expect(saves[1]).toMatchObject({ base_rev: 2, text: "crow sails north" });
        expect(text).toBe("remote crow sails north");
        expect(editor.state.doc.toString()).toBe(text);
    } finally {
        release(); close?.(); await wait(10); globalThis.fetch = previousFetch;
        if (previousWindow) Object.defineProperty(globalThis, "Window", previousWindow); else Reflect.deleteProperty(globalThis, "Window");
        restore();
    }
});

test("@core source retries a failed leaving save after persisted pageshow", async () => {
    const restore = installDOM();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    const previousFetch = globalThis.fetch;
    const saves: Record<string, unknown>[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const name = String(url).split("/").pop();
        if (name === "read") return Response.json({ rev: 1, title: "Crow", text: "crow" });
        if (name === "head") return Response.json({ rev: 1, title: "Crow", image_version: 0, conflict_version: "0" });
        if (name === "save") {
            saves.push(JSON.parse(String(init?.body)));
            if (saves.length === 1) return Response.json({ error: "disk full" }, { status: 500 });
            return Response.json({ rev: 2, patch: null, conflicts: [], ids: {}, merged: false });
        }
        throw new Error(`Unexpected request: ${name}`);
    }) as typeof fetch;
    let close: (() => void) | undefined;
    try {
        window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
        const root = document.createElement("div"); document.body.append(root);
        close = mount(root, { api: "/api/" });
        await wait(20);
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 4, insert: " sails" } });
        window.dispatchEvent(pageEvent("pagehide"));
        await wait(20);
        expect(saves).toHaveLength(1);
        window.dispatchEvent(pageEvent("pageshow", true));
        await wait(950);
        expect(saves).toHaveLength(2);
        expect(saves[1]).toMatchObject({ base_rev: 1, text: "crow sails" });
        expect(editor.state.doc.toString()).toBe("crow sails");
    } finally {
        close?.(); await wait(10); globalThis.fetch = previousFetch;
        if (previousWindow) Object.defineProperty(globalThis, "Window", previousWindow); else Reflect.deleteProperty(globalThis, "Window");
        restore();
    }
});

test("source heading follows a rename without a text revision", async () => {
    const restore = installDOM();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    const previousFetch = globalThis.fetch;
    let title = "Crow";
    const requests: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
        const name = String(url).split("/").pop()!;
        requests.push(name);
        if (name === "read") return Response.json({ rev: 1, title, text: "crow" });
        if (name === "head") return Response.json({ rev: 1, title, image_version: 0, conflict_version: "0" });
        throw new Error(`Unexpected request: ${name}`);
    }) as typeof fetch;
    let close: (() => void) | undefined;
    try {
        window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
        const root = document.createElement("div"); document.body.append(root);
        close = mount(root, { api: "/api/" });
        await wait(20);
        expect(root.querySelector(".notes-source-title")?.textContent).toBe("Crow");
        title = "Chart";
        await wait(1100);
        expect(root.querySelector(".notes-source-title")?.textContent).toBe("Chart");
        expect(requests.filter(name => name === "read")).toHaveLength(1);
        expect(requests).not.toContain("changes");
    } finally {
        close?.(); await wait(10); globalThis.fetch = previousFetch;
        if (previousWindow) Object.defineProperty(globalThis, "Window", previousWindow); else Reflect.deleteProperty(globalThis, "Window");
        restore();
    }
});

test("source applies a save patch across typing and follows live changes", async () => {
    const restore = installDOM();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    const previousFetch = globalThis.fetch;
    let rev = 1;
    let text = "crow\n";
    let conflictVersion = "0";
    let release: (() => void) | undefined;
    let calls = 0;
    const requests: Array<{ name: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const name = String(url).split("/").pop()!;
        const body = JSON.parse(String(init?.body));
        requests.push({ name, body });
        if (name === "read") return Response.json({ rev, text, title: "Crow" });
        if (name === "head") return Response.json({ rev, title: "Crow", image_version: 0, conflict_version: conflictVersion });
        if (name === "changes") return Response.json({ rev, text, marks: [], revisions: [] });
        if (name === "save") {
            calls++;
            if (calls === 1) {
                await new Promise<void>(resolve => { release = resolve; });
                rev = 2; text = "raven\n";
                return Response.json({ rev, merged: true, patch: [{ from: 0, to: 4, insert: "raven" }], conflicts: [], ids: {} });
            }
            rev++; text = String(body.text);
            return Response.json({ rev, merged: false, patch: null, conflicts: [], ids: {} });
        }
        throw new Error(name);
    }) as typeof fetch;
    let close: (() => void) | undefined;
    try {
        window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
        const root = document.createElement("div"); document.body.append(root);
        close = mount(root, { api: "/api/" });
        await wait(20);
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        editor.dispatch({ changes: { from: 4, to: 4, insert: "!" } });
        root.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }));
        await wait(10);
        editor.dispatch({ changes: { from: 5, to: 5, insert: "?" } });
        release!();
        await wait(30);
        expect(editor.state.doc.toString()).toBe("raven!?\n");
        const saves = requests.filter(request => request.name === "save");
        expect(saves.map(request => request.body.base_rev)).toEqual([1, 2]);
        expect(text).toBe("raven!?\n");
        rev++; text = "changed elsewhere\n"; conflictVersion = "1";
        await wait(1100);
        expect(editor.state.doc.toString()).toBe(text);
        expect(requests.some(request => request.name === "changes")).toBe(true);
        expect(requests.some(request => request.name === "conflicts")).toBe(false);
    } finally {
        close?.(); await wait(10); globalThis.fetch = previousFetch;
        if (previousWindow) Object.defineProperty(globalThis, "Window", previousWindow); else Reflect.deleteProperty(globalThis, "Window");
        restore();
    }
});

test("source reconciles a dirty draft when another writer changes the same text", async () => {
    const restore = installDOM();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    const previousFetch = globalThis.fetch;
    let rev = 1;
    const saves: unknown[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const name = String(url).split("/").pop();
        if (name === "read") return Response.json({ rev: 1, title: "Crow", text: "crow\n" });
        if (name === "head") return Response.json({ rev, title: "Crow", image_version: 0, conflict_version: "0" });
        if (name === "save") {
            saves.push(JSON.parse(String(init?.body)));
            return Response.json({ rev: 2, patch: [{ from: 0, to: 4, insert: "theirs" }], conflicts: [{ id: 1 }], merged: true, ids: {} });
        }
        throw new Error(`Unexpected request: ${name}`);
    }) as typeof fetch;
    let close: (() => void) | undefined;
    try {
        window.history.replaceState(null, "", "?note=note_01ARZ3NDEKTSV4RRFFQ69G5FAV");
        const root = document.createElement("div");
        document.body.append(root);
        close = mount(root, { api: "/api/" });
        await wait(850);
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
        rev = 2;
        editor.dispatch({ changes: { from: 0, to: 4, insert: "mine" } });
        await wait(400);
        expect(saves).toEqual([{
            id: "note_01ARZ3NDEKTSV4RRFFQ69G5FAV", base_rev: 1, text: "mine\n",
            conflict_updates: [], editor: { id: expect.any(String), seq: 1 },
        }]);
        expect(editor.state.doc.toString()).toBe("theirs\n");
        expect(root.textContent).toContain(CONFLICT_NOTICE);
    } finally {
        close?.();
        await wait(10);
        globalThis.fetch = previousFetch;
        if (previousWindow) Object.defineProperty(globalThis, "Window", previousWindow); else Reflect.deleteProperty(globalThis, "Window");
        restore();
    }
});

test("source maps the cursor through live patches and full-text fallbacks", async () => {
    const restore = installDOM();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "Window");
    Object.defineProperty(globalThis, "Window", { configurable: true, value: window.Window });
    const previousFetch = globalThis.fetch;
    let rev = 1;
    let text = "crow\nmap\n";
    globalThis.fetch = (async (url: string | URL | Request) => {
        const name = String(url).split("/").pop();
        if (name === "read") return Response.json({ rev, title: "Crow", text });
        if (name === "head") return Response.json({ rev, title: "Crow", image_version: 0, conflict_version: "0" });
        if (name === "changes" && rev === 2) {
            return Response.json({ rev, patch: [{ from: 0, to: 0, insert: "safe\n" }], marks: [], revisions: [] });
        }
        if (name === "changes") return Response.json({ rev, text, marks: [], revisions: [] });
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
        editor.dispatch({ selection: { anchor: 7 } });
        rev = 2;
        text = `safe\n${text}`;
        await wait(1100);
        expect(editor.state.doc.toString()).toBe(text);
        expect(editor.state.selection.main.head).toBe(12);
        rev = 3;
        text += "stern\n";
        await wait(1100);
        expect(editor.state.doc.toString()).toBe(text);
        expect(editor.state.selection.main.head).toBe(12);
    } finally {
        close?.();
        await wait(10);
        globalThis.fetch = previousFetch;
        if (previousWindow) Object.defineProperty(globalThis, "Window", previousWindow); else Reflect.deleteProperty(globalThis, "Window");
        restore();
    }
});
