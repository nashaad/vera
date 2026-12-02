import { expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

const LIMIT = "Search is limited to 1,000 characters and 16 words.";
const SIXTEEN_WORDS = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen";

async function waitFor(check: () => boolean, attempts = 150): Promise<void> {
    for (let attempt = 0; attempt < attempts; attempt++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for Notes");
}

test("search refuses in the list without forwarding and recovers on valid input", async () => {
    const restore = installDOM();
    const originalFetch = globalThis.fetch;
    const queries: string[] = [];
    let renames = 0;
    let heads = 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        if (name === "library") return Response.json([]);
        if (name === "discover") {
            const query = JSON.parse(String(init?.body)).query as string;
            queries.push(query);
            if (query === "host refusal") return Response.json({ error: LIMIT }, { status: 400 });
            return Response.json({ notes: [{ id: "a", title: "Chart", updatedAt: 1 }], nextOffset: null, sort: "relevance" });
        }
        if (name === "read") return Response.json({ rev: 1, title: "Chart", text: "crow" });
        if (name === "rename") { renames++; return Response.json({}); }
        if (name === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (name === "editors") return Response.json({ pages: [], nextOffset: null });
        if (name === "editor-default") return Response.json({ editor: null });
        if (name === "backlinks") return Response.json({ backlinks: [], next_cursor: null });
        if (name === "head") {
            heads++;
            const title = ["Chart", "New title", "Another title", "One more title"][Math.min(renames, 3)];
            return Response.json({ rev: 1, title, image_version: 0, conflict_version: "0" });
        }
        throw new Error(`Unexpected route ${name}`);
    }) as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await waitFor(() => root.querySelector(".notes-row") !== null);
        root.querySelector<HTMLButtonElement>(".notes-row")!.click();
        await waitFor(() => root.querySelector(".notes-title") !== null);
        const search = root.querySelector<HTMLInputElement>(".notes-search")!;
        const title = root.querySelector<HTMLInputElement>(".notes-title")!;
        const list = root.querySelector<HTMLElement>(".notes-list")!;
        search.value = "x".repeat(1001);
        search.dispatchEvent(new window.Event("input", { bubbles: true }));
        await waitFor(() => list.textContent === LIMIT);
        expect(search.value).toHaveLength(1001);
        expect(list.querySelector(".notes-row")).toBeNull();
        await new Promise(resolve => setTimeout(resolve, 300));
        title.value = "New title";
        title.dispatchEvent(new window.Event("change", { bubbles: true }));
        await waitFor(() => renames === 1);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(queries).toEqual([""]);
        expect(list.textContent).toBe(LIMIT);

        search.value = `${SIXTEEN_WORDS} seventeen`;
        search.dispatchEvent(new window.Event("input", { bubbles: true }));
        await waitFor(() => list.textContent === LIMIT);
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(queries).toEqual([""]);

        search.value = "host refusal";
        search.dispatchEvent(new window.Event("input", { bubbles: true }));
        await waitFor(() => queries.includes("host refusal"));
        await waitFor(() => list.textContent === LIMIT);
        title.value = "Another title";
        title.dispatchEvent(new window.Event("change", { bubbles: true }));
        await waitFor(() => renames === 2);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(queries.filter(query => query === "host refusal")).toHaveLength(1);

        search.value = "harbor";
        search.dispatchEvent(new window.Event("input", { bubbles: true }));
        await waitFor(() => queries.includes("harbor") && list.querySelector(".notes-row") !== null);
        expect(search.value).toBe("harbor");
        expect(list.textContent).not.toBe(LIMIT);

        search.value = SIXTEEN_WORDS;
        search.dispatchEvent(new window.Event("input", { bubbles: true }));
        await waitFor(() => queries.includes(SIXTEEN_WORDS));
        const headsBefore = heads;
        await waitFor(() => heads >= headsBefore + 2, 700);
        expect(queries.filter(query => query === SIXTEEN_WORDS)).toHaveLength(1);

        title.value = "One more title";
        title.dispatchEvent(new window.Event("change", { bubbles: true }));
        await waitFor(() => queries.filter(query => query === SIXTEEN_WORDS).length === 2);
    } finally {
        stop();
        await new Promise(resolve => setTimeout(resolve, 10));
        globalThis.fetch = originalFetch;
        restore();
    }
});
