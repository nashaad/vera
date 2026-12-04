import { expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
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
        expect(await desktop.openHandler!({ note: "first" })).toBe(true);
        const frame = root.querySelector("iframe")!;
        let stored = false;
        Object.defineProperty(frame, "contentWindow", { value: { noteTab: { dispose() {}, flush: async () => stored } } });
        expect(await desktop.openHandler!({ note: "second" })).toBe(false);
        expect(await desktop.closeTabHandler!()).toBe(true);
        expect(root.querySelector("iframe")).toBe(frame);
        stored = true;
        expect(await desktop.openHandler!({ note: "second" })).toBe(true);
        expect(root.querySelector("iframe")?.src).toEndWith("editor?note=second");
        expect(await desktop.closeTabHandler!()).toBe(true);
        expect(root.querySelector("iframe")?.src).toEndWith("editor?note=first");
    } finally {
        stop();
        globalThis.fetch = original;
        restore();
    }
});
