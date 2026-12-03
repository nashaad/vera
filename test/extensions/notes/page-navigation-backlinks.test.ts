import { expect, test } from "bun:test";
import { NoteLinks } from "../../../extensions/notes/browser/links.ts";
import { mount } from "../../../extensions/notes/browser/main.ts";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function waitFor(check: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for Notes");
}

test("backlink excerpts display parsed labels and titles", async () => {
    const restore = installDOM();
    const api = {
        backlinks: async () => ({ backlinks: [{ id: "source", title: "Source", text: "See [[Harbor log]] and [[Chart#^abc|Port\\|side]] and [[Crow#^xyz]].", paragraph: 0, rev: 1, block_id: null, updated_at: 1 }], next_cursor: null }),
    } as unknown as NotesApi;
    const links = new NoteLinks(api, "target", () => {}, () => {});
    try {
        await waitFor(() => links.backlinks.querySelector(".notes-backlink") !== null);
        expect(links.backlinks.querySelector("span")?.textContent).toBe("See Harbor log and Port|side and Crow.");
    } finally {
        links.destroy();
        restore();
    }
});

test("empty backlinks use muted text and follow refreshes", async () => {
    const restore = installDOM();
    let hasBacklinks = false;
    const api = {
        backlinks: async () => ({
            backlinks: hasBacklinks ? [{ id: "source", title: "Source", text: "[[Crow]]", paragraph: 0, rev: 1, block_id: null, updated_at: 1 }] : [],
            next_cursor: null,
        }),
    } as unknown as NotesApi;
    const links = new NoteLinks(api, "target", () => {}, () => {});
    try {
        await waitFor(() => links.backlinks.querySelector(".notes-muted") !== null);
        expect(links.backlinks.querySelector("h2")?.textContent).toBe("Backlinks");
        expect(links.backlinks.querySelector(".notes-muted")?.textContent).toBe("No backlinks.");
        hasBacklinks = true;
        links.refreshBacklinks();
        await waitFor(() => links.backlinks.querySelector(".notes-backlink") !== null);
        expect(links.backlinks.querySelector(".notes-muted")).toBeNull();
        hasBacklinks = false;
        links.refreshBacklinks();
        await waitFor(() => links.backlinks.querySelector(".notes-muted") !== null);
        expect(links.backlinks.querySelector(".notes-backlink")).toBeNull();
        expect(links.backlinks.querySelector(".notes-muted")?.textContent).toBe("No backlinks.");
    } finally {
        links.destroy();
        restore();
    }
});

test("note rows use roving focus without changing selection", async () => {
    const restore = installDOM();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => new URL(String(input)).pathname === "/library" ? Response.json([]) : Response.json({ notes: [
        { id: "a", title: "A", updatedAt: 3 },
        { id: "b", title: "B", updatedAt: 2 },
        { id: "c", title: "C", updatedAt: 1 },
    ], nextOffset: null, sort: "relevance" })) as unknown as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await waitFor(() => root.querySelectorAll(".notes-row").length === 3);
        const rows = Array.from(root.querySelectorAll<HTMLButtonElement>(".notes-row"));
        expect(rows.map(row => row.tabIndex)).toEqual([0, -1, -1]);
        rows[0]!.focus();
        for (const [key, index] of [["ArrowDown", 1], ["End", 2], ["ArrowUp", 1], ["Home", 0]] as const) {
            document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
            expect(document.activeElement).toBe(rows[index]!);
            expect(rows.filter(row => row.tabIndex === 0)).toEqual([rows[index]!]);
        }
        expect(root.querySelector(".notes-row[aria-current]")).toBeNull();
    } finally {
        stop();
        globalThis.fetch = originalFetch;
        restore();
    }
});

test("switching disables creation and both old and newly mounted titles", async () => {
    const restore = installDOM();
    const originalFetch = globalThis.fetch;
    let releaseRead: ((value: Response) => void) | undefined;
    let releaseEditors: ((value: Response) => void) | undefined;
    let holdRead = false;
    let holdEditors = false;
    let failRead = false;
    globalThis.fetch = (async (input: string | URL | Request) => {
        const route = new URL(String(input)).pathname.slice(1);
        if (route === "library") return Response.json([]);
        if (route === "discover") return Response.json({ notes: [{ id: "a", title: "A", updatedAt: 2 }, { id: "b", title: "B", updatedAt: 1 }], nextOffset: null, sort: "relevance" });
        if (route === "read" && holdRead) return await new Promise<Response>(resolve => { releaseRead = resolve; });
        if (route === "read" && failRead) return Response.json({ error: "Unavailable" }, { status: 404 });
        if (route === "read") return Response.json({ rev: 1, title: "A", text: "crow" });
        if (route === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (route === "editors" && holdEditors) return await new Promise<Response>(resolve => { releaseEditors = resolve; });
        if (route === "editors") return Response.json({ pages: [], nextOffset: null });
        if (route === "editor-default") return Response.json({ editor: null });
        if (route === "backlinks") return Response.json({ backlinks: [], next_cursor: null });
        throw new Error(`Unexpected route ${route}`);
    }) as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await waitFor(() => root.querySelectorAll(".notes-row").length === 2);
        root.querySelector<HTMLButtonElement>(".notes-row")!.click();
        const create = root.querySelector<HTMLButtonElement>(".notes-new-note")!;
        await waitFor(() => root.querySelector<HTMLInputElement>(".notes-title") !== null && !create.disabled);
        holdRead = true;
        holdEditors = true;
        root.querySelectorAll<HTMLButtonElement>(".notes-row")[1]!.click();
        expect(create.disabled).toBe(true);
        expect(root.querySelector<HTMLInputElement>(".notes-title")!.disabled).toBe(true);
        await waitFor(() => releaseRead !== undefined);
        releaseRead!(Response.json({ rev: 1, title: "B", text: "raven" }));
        await waitFor(() => releaseEditors !== undefined);
        expect(root.querySelector<HTMLInputElement>(".notes-title")!.value).toBe("B");
        expect(root.querySelector<HTMLInputElement>(".notes-title")!.disabled).toBe(true);
        releaseEditors!(Response.json({ pages: [], nextOffset: null }));
        await waitFor(() => !create.disabled);
        expect(root.querySelector<HTMLInputElement>(".notes-title")!.disabled).toBe(false);
        holdRead = false;
        failRead = true;
        root.querySelector<HTMLButtonElement>(".notes-row")!.click();
        expect(create.disabled).toBe(true);
        await waitFor(() => !create.disabled);
        expect(root.querySelector<HTMLInputElement>(".notes-title")!.value).toBe("B");
        expect(root.querySelector<HTMLInputElement>(".notes-title")!.disabled).toBe(false);
    } finally {
        stop();
        await new Promise(resolve => setTimeout(resolve, 0));
        globalThis.fetch = originalFetch;
        restore();
    }
});
