import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

describe("Notes page draft and context", () => {
    let restoreDOM: () => void;
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        restoreDOM = installDOM();
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        restoreDOM();
    });

    test("@core the open note supplies the active editor selection to desktop context", async () => {
        const desktop = new FakeDesktop();
        const root = document.createElement("div");
        document.body.append(root);
        globalThis.fetch = (async (url: RequestInfo | URL) => {
            const name = String(url).split("/").pop();
            if (name === "library") return Response.json([]);
            if (name === "discover") return Response.json({ notes: [], nextOffset: null });
            if (name === "head") return Response.json({ rev: 1, title: "Map" });
            throw new Error(String(url));
        }) as typeof fetch;
        const stop = mount(root, { api: "/notes/", desktop });
        try {
            expect(desktop.provider).toBeUndefined();
            expect(await desktop.openHandler!({ note: "map" })).toBe(true);
            const frame = root.querySelector("iframe")!;
            Object.defineProperty(frame, "contentWindow", { value: { noteTab: { dispose() {}, context: () => "Selected text" } } });
            expect(desktop.provider!()).toEqual({ label: "Map", text: "Selected text" });
        } finally {
            stop();
        }
        expect(desktop.provider).toBeUndefined();
    });

});
