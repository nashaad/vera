import { expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

const tick = () => new Promise(resolve => setTimeout(resolve, 10));
test("list pager retains focus across pages and failures, and leaves moved focus alone", async () => {
    const restore = installDOM();
    const originalFetch = globalThis.fetch;
    let fail = false;
    let hold = false;
    let release: (() => void) | undefined;
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        if (String(_input).endsWith("/library")) return Response.json([]);
        if (hold) await new Promise<void>(resolve => { release = resolve; });
        if (fail) throw new TypeError("offline");
        const { offset } = JSON.parse(String(init?.body));
        return Response.json({ notes: [], sort: "relevance", nextOffset: offset===0 ? 50 : offset===50 ? 100 : null });
    }) as typeof fetch;
    const root = document.createElement("div"); document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await tick();
        const pager = (label: string) => root.querySelector<HTMLButtonElement>(`.notes-paging [aria-label="${label}"]`)!;
        const next = pager("Next page");
        const previous = pager("Previous page");
        expect(previous.disabled).toBe(true);
        next.focus(); next.click(); await tick();
        expect(document.activeElement).toBe(next);
        next.click(); await tick();
        expect(next.disabled).toBe(true);
        expect(document.activeElement).toBe(previous);
        fail = true; previous.click(); await tick();
        expect(document.activeElement).toBe(previous);
        expect(next.disabled).toBe(true);
        fail = false; previous.click(); await tick();
        expect(document.activeElement).toBe(previous);
        expect(next.disabled).toBe(false);
        next.focus(); fail = true; next.click(); await tick();
        expect(document.activeElement).toBe(next);
        fail = false;
        const search = root.querySelector<HTMLButtonElement>('.discovery-heading [aria-label="Search notes"]')!;
        hold = true; next.focus(); next.click(); await tick();
        search.focus(); release!(); await tick();
        expect(document.activeElement).toBe(search);
    } finally { stop(); globalThis.fetch = originalFetch; restore(); }
});
