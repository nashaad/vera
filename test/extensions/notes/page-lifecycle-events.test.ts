import { expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

test("@core switching and closing wait for the active note to save", async () => {
    const restore = installDOM();
    const original = globalThis.fetch;
    const desktop = new FakeDesktop();
    const root = document.createElement("div");
    document.body.append(root);
    globalThis.fetch = (async (url: RequestInfo | URL) => {
        const route = String(url).split("/").pop();
        if (route === "head") return Response.json({ rev: 1, title: "Map" });
        if (route === "discover") return Response.json({ notes: [], nextOffset: null });
        return Response.json([]);
    }) as typeof fetch;
    const stop = mount(root, { api: "/notes/", desktop });
    try {
        expect(await desktop.openHandler!({ note: "first" }, { history: false })).toBe(true);
        const frame = root.querySelector("iframe")!;
        let stored = false;
        Object.defineProperty(frame, "contentWindow", { value: { noteTab: { dispose() {}, flush: async () => stored } } });
        expect(await desktop.openHandler!({ note: "second" }, { history: false })).toBe(false);
        expect(await desktop.closeTabHandler!()).toBe(true);
        expect(root.querySelector("iframe")).toBe(frame);
        stored = true;
        expect(await desktop.openHandler!({ note: "second" }, { history: false })).toBe(true);
        expect(root.querySelector("iframe")?.src).toEndWith("editor?note=second");
        expect(await desktop.closeTabHandler!()).toBe(true);
        expect(root.querySelector("iframe")?.src).toEndWith("editor?note=first");
    } finally {
        stop();
        globalThis.fetch = original;
        restore();
    }
});

for (const name of ["pane-context-main-notes-center", "pane-context-side-notes-pane", "ordinary-browser"]) {
    test(`@core pagehide starts the active editor's flush in ${name}`, async () => {
        const restore = installDOM();
        window.name = name;
        const original = globalThis.fetch;
        const desktop = new FakeDesktop();
        const root = document.createElement("div");
        document.body.append(root);
        let saving = false;
        let finish!: () => void;
        const pending = new Promise<void>(resolve => { finish = resolve; });
        globalThis.fetch = (async (url: RequestInfo | URL) => {
            const route = String(url).split("/").pop();
            if (route === "head") return Response.json({ rev: 1, title: "Map" });
            if (route === "discover") return Response.json({ notes: [], nextOffset: null });
            if (route === "save") {
                saving = true;
                await pending;
                return Response.json({ ok: true });
            }
            return Response.json([]);
        }) as typeof fetch;
        const stop = mount(root, { api: "/notes/", desktop });
        try {
            expect(await desktop.openHandler!({ note: "first" }, { history: false })).toBe(true);
            const frame = root.querySelector("iframe")!;
            let saved!: Promise<boolean>;
            Object.defineProperty(frame, "contentWindow", { value: { noteTab: {
                dispose() {},
                flush() {
                    saved = fetch("/notes/save", { method: "POST" }).then(response => response.ok);
                    return saved;
                },
            } } });
            window.dispatchEvent(new window.Event("pagehide"));
            expect(saving).toBe(true);
            finish();
            expect(await saved).toBe(true);
        } finally {
            finish();
            stop();
            globalThis.fetch = original;
            restore();
        }
    });
}
