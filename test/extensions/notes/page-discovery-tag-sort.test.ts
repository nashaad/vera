import { afterEach, beforeEach, expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

interface FakeTag { title: string; total: number; modified: number }

// The fake keeps the sort that discover saves, so a tags request sent before the save shows the old order.
let restore: () => void;
let originalFetch: typeof fetch;
let savedSort: string;
let tagRows: FakeTag[];
let desktop: FakeDesktop;
let root: HTMLElement;
let stop: (() => void) | undefined;

function json(value: unknown): Response {
    return Response.json(value);
}

function sortedTags(sorted: boolean): FakeTag[] {
    const byTitle = [...tagRows].sort((a, b) => a.title.localeCompare(b.title));
    if (!sorted || savedSort === "relevance" || savedSort === "titleAsc") return byTitle;
    if (savedSort === "sizeDesc") return byTitle.sort((a, b) => b.total - a.total);
    if (savedSort === "modifiedDesc") return byTitle.sort((a, b) => b.modified - a.modified);
    return byTitle;
}

function library(body: Record<string, unknown>): Response {
    switch (body.action) {
        case "folders":
        case "entries":
        case "path":
            return json([]);
        case "pins":
            return json([]);
        case "tags":
            return json(sortedTags(body.sorted === true).map(tag => ({ title: tag.title, total: tag.total })));
        default: throw new Error(`Unexpected library action ${String(body.action)}`);
    }
}

function discover(body: Record<string, unknown>): Response {
    if (typeof body.saveSort === "string") savedSort = body.saveSort;
    return json({ notes: [], nextOffset: null, sort: savedSort });
}

beforeEach(() => {
    restore = installDOM();
    window.HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
    window.HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new window.Event("close"));
    };
    window.HTMLElement.prototype.hidePopover = function () {};
    originalFetch = globalThis.fetch;
    savedSort = "relevance";
    tagRows = [
        { title: "alpha", total: 1, modified: 100 },
        { title: "beta", total: 1, modified: 300 },
        { title: "charlie", total: 1, modified: 200 },
        { title: "echo", total: 2, modified: 250 },
    ];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
        if (name === "library") return library(body);
        if (name === "discover") return discover(body);
        if (name === "changes") return json({ changes: [], marker: 0 });
        throw new Error(`Unexpected route ${name}`);
    }) as typeof fetch;
    root = document.createElement("div");
    document.body.append(root);
    desktop = new FakeDesktop();
    stop = mount(root, { api: "http://localhost/", desktop });
});

afterEach(async () => {
    stop?.();
    await new Promise(resolve => setTimeout(resolve, 20));
    globalThis.fetch = originalFetch;
    restore();
});

async function waitFor(check: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 150; attempt++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for Notes");
}

function tagLabels(): string[] {
    return Array.from(root.querySelectorAll<HTMLButtonElement>(".notes-tree-items button"))
        .map(button => button.textContent!.replace(/ \(\d+\)$/, ""));
}

test("@core choosing a sort while Tags is selected reorders the tags shown", async () => {
    const segment = root.querySelector<HTMLButtonElement>('[aria-label="Navigation view"] [data-value="tags"]');
    await waitFor(() => segment !== null);
    segment!.click();
    await waitFor(() => tagLabels().length === 4);
    expect(tagLabels()).toEqual(["#alpha", "#beta", "#charlie", "#echo"]);
    const sort = root.querySelector<HTMLSelectElement>('select[aria-label="Sort notes"]')!;
    sort.value = "sizeDesc";
    sort.dispatchEvent(new window.Event("change"));
    await waitFor(() => tagLabels()[0] === "#echo");
    expect(savedSort).toBe("sizeDesc");
    expect(tagLabels()).toEqual(["#echo", "#alpha", "#beta", "#charlie"]);
});
