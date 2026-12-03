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

test("the search palette refuses over-limit input without forwarding and recovers on valid input", async () => {
    const restore = installDOM();
    window.HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
    window.HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new window.Event("close"));
    };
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
        root.querySelector<HTMLButtonElement>('.discovery-heading [aria-label="Search notes"]')!.click();
        const palette = root.querySelector<HTMLDialogElement>(".notes-palette")!;
        const search = palette.querySelector<HTMLInputElement>(".notes-palette-input")!;
        const list = palette.querySelector<HTMLElement>(".notes-palette-results")!;
        await waitFor(() => queries.length === 2);
        const before = queries.length;
        const type = (value: string) => {
            search.value = value;
            search.dispatchEvent(new window.Event("input", { bubbles: true }));
        };

        type("x".repeat(1001));
        await waitFor(() => list.textContent === LIMIT);
        expect(search.value).toHaveLength(1001);
        expect(list.querySelector(".notes-palette-row")).toBeNull();
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(queries).toHaveLength(before);

        type(`${SIXTEEN_WORDS} seventeen`);
        await waitFor(() => list.textContent === LIMIT);
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(queries).toHaveLength(before);

        type("host refusal");
        await waitFor(() => queries.includes("host refusal"));
        await waitFor(() => list.textContent === LIMIT);
        expect(list.querySelector("[role=alert]")).not.toBeNull();

        type("harbor");
        await waitFor(() => queries.includes("harbor") && list.querySelector(".notes-palette-row") !== null);
        expect(list.textContent).not.toContain(LIMIT);

        type(SIXTEEN_WORDS);
        await waitFor(() => queries.includes(SIXTEEN_WORDS));
        expect(queries.filter(query => query === SIXTEEN_WORDS)).toHaveLength(1);
    } finally {
        stop();
        await new Promise(resolve => setTimeout(resolve, 10));
        globalThis.fetch = originalFetch;
        restore();
    }
});
