import { expect, test } from "bun:test";
import { NoteLinks } from "../../../extensions/notes/browser/links.ts";
import { mount } from "../../../extensions/notes/browser/main.ts";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

const tick = () => new Promise(resolve => setTimeout(resolve, 10));
const button = (root: ParentNode, label: string) => Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(item => item.textContent === label)!;

test("backlinks pager retains focus across pages, failures, and refreshes", async () => {
    const restore = installDOM();
    const cursors = [{ id: "a", updated_at: 1, paragraph: 0 }, { id: "b", updated_at: 1, paragraph: 0 }];
    let fail = false;
    let release: (() => void) | undefined;
    let hold = false;
    const api = { backlinks: async (_id: string, after: typeof cursors[number] | null) => {
        if (hold) await new Promise<void>(resolve => { release = resolve; });
        if (fail) throw new Error("offline");
        return { backlinks: [], next_cursor: after === null ? cursors[0] : after.id === "a" ? cursors[1] : null };
    } } as unknown as NotesApi;
    const links = new NoteLinks(api, "target", () => {}, () => {});
    const outside = document.createElement("input");
    document.body.append(links.backlinks, outside);
    try {
        await tick();
        let next = button(links.backlinks, "Next page");
        next.focus(); next.click(); await tick();
        expect(document.activeElement).toBe(button(links.backlinks, "Next page"));
        next = button(links.backlinks, "Next page");
        next.click(); await tick();
        expect(document.activeElement).toBe(button(links.backlinks, "First page"));
        const first = button(links.backlinks, "First page");
        fail = true; first.click(); await tick();
        expect(document.activeElement).toBe(first);
        fail = false; first.click(); await tick();
        expect(document.activeElement).toBe(button(links.backlinks, "Next page"));
        next = button(links.backlinks, "Next page");
        fail = true; next.click(); await tick();
        expect(document.activeElement).toBe(next);
        fail = false;
        outside.focus(); links.refreshBacklinks(); await tick();
        expect(document.activeElement).toBe(outside);
        next = button(links.backlinks, "Next page");
        hold = true; next.focus(); next.click(); await tick();
        outside.focus(); release!(); await tick();
        expect(document.activeElement).toBe(outside);
    } finally { links.destroy(); restore(); }
});

test("a queued backlinks refresh restores a failed page before the next press", async () => {
    const restore = installDOM();
    const cursor = { id: "a", updated_at: 1, paragraph: 0 };
    const calls: Array<typeof cursor | null> = [];
    let reject!: (error: Error) => void;
    const errors: string[] = [];
    const api = { backlinks: async (_id: string, after: typeof cursor | null) => {
        calls.push(after);
        if (calls.length === 2) return new Promise((_resolve, fail) => { reject = fail; });
        return { backlinks: [], next_cursor: after === null ? cursor : null };
    } } as unknown as NotesApi;
    const links = new NoteLinks(api, "target", () => {}, error => errors.push(error));
    document.body.append(links.backlinks);
    try {
        await tick();
        const next = button(links.backlinks, "Next page");
        next.focus(); next.click();
        links.refreshBacklinks();
        reject(new Error("offline"));
        await tick();
        expect(calls).toEqual([null, cursor, null]);
        expect(document.activeElement).toBe(button(links.backlinks, "Next page"));
        expect((links as unknown as { pressedPage?: HTMLButtonElement }).pressedPage).toBeUndefined();
        expect(errors).toEqual(["Could not load backlinks: offline"]);
        button(links.backlinks, "Next page").click();
        await tick();
        expect(calls.at(-1)).toEqual(cursor);
        expect(document.activeElement).toBe(button(links.backlinks, "First page"));
    } finally { links.destroy(); restore(); }
});

test("list pager retains focus across pages, failures, and search", async () => {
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
        const search = root.querySelector<HTMLInputElement>(".notes-search")!;
        search.focus(); search.value = "crow"; search.dispatchEvent(new window.Event("input", { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(document.activeElement).toBe(search);
        hold = true; next.focus(); next.click(); await tick();
        search.focus(); release!(); await tick();
        expect(document.activeElement).toBe(search);
    } finally { stop(); globalThis.fetch = originalFetch; restore(); }
});
