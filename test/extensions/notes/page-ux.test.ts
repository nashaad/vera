import { expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

const NOTE_ID = "note_01ARZ3NDEKTSV4RRFFQ69G5FAV";

async function waitFor(check: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for Notes");
}

function key(target: Element, value: string): void {
    target.dispatchEvent(new window.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
}

test("Upload and More menus provide keyboard actions and return focus", async () => {
    const restore = installDOM();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
        const name = new URL(String(input)).pathname.slice(1);
        if (name === "library") return Response.json([]);
        if (name === "discover") return Response.json({ notes: [{ id: NOTE_ID, title: "Chart", updatedAt: 1 }], nextOffset: null, sort: "relevance" });
        if (name === "read") return Response.json({ rev: 1, title: "Chart", text: "crow" });
        if (name === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (name === "editors") return Response.json({ pages: [], nextOffset: null });
        if (name === "editor-default") return Response.json({ editor: null });
        if (name === "backlinks") return Response.json({ backlinks: [], next_cursor: null });
        throw new Error(`Unexpected route ${name}`);
    }) as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await waitFor(() => root.querySelector(".notes-row") !== null);
        const upload = root.querySelector<HTMLButtonElement>('button[aria-label="Upload"]')!;
        key(upload, "ArrowDown");
        expect(document.activeElement?.textContent).toBe("Files");
        key(document.activeElement!, "End");
        expect(document.activeElement?.textContent).toBe("Folder");
        key(document.activeElement!, "Escape");
        expect(document.activeElement).toBe(upload);
        upload.click();
        const outsideUpload = new window.Event("pointerdown", { bubbles: true, cancelable: true });
        document.body.dispatchEvent(outsideUpload);
        expect(outsideUpload.defaultPrevented).toBe(true);
        expect(upload.getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement).toBe(upload);
        let pageFileClicks = 0;
        upload.closest(".notes-upload-tools")!.querySelector('input[type="file"]')!.addEventListener("click", () => { pageFileClicks++; });
        key(upload, "ArrowDown");
        key(document.activeElement!, "Enter");
        expect(pageFileClicks).toBe(1);
        expect(document.activeElement).toBe(upload);

        const list = root.querySelector<HTMLElement>(".notes-list")!;
        list.scrollTop = 42;
        root.querySelector<HTMLButtonElement>(".notes-row")!.click();
        await waitFor(() => root.querySelector('button[aria-label="More"]') !== null);
        expect(list.scrollTop).toBe(42);
        const more = root.querySelector<HTMLButtonElement>('button[aria-label="More"]')!;
        key(more, "ArrowDown");
        expect(document.activeElement?.textContent).toBe("Upload files into this note");
        key(document.activeElement!, "End");
        expect(document.activeElement?.textContent).toBe("Export");
        key(document.activeElement!, "Home");
        expect(document.activeElement?.textContent).toBe("Upload files into this note");
        key(document.activeElement!, "Escape");
        expect(document.activeElement).toBe(more);
        more.click();
        const outsideMore = new window.Event("pointerdown", { bubbles: true, cancelable: true });
        document.body.dispatchEvent(outsideMore);
        expect(outsideMore.defaultPrevented).toBe(true);
        expect(more.getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement).toBe(more);
        let noteFileClicks = 0;
        more.closest(".notes-upload-tools")!.querySelector('input[type="file"]')!.addEventListener("click", () => { noteFileClicks++; });
        key(more, "ArrowDown");
        key(document.activeElement!, "Enter");
        expect(noteFileClicks).toBe(1);
        expect(document.activeElement).toBe(more);
    } finally {
        stop();
        await new Promise(resolve => setTimeout(resolve, 10));
        globalThis.fetch = originalFetch;
        restore();
    }
});

test("a deleted note shows a themed recovery state", async () => {
    const restore = installDOM();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => input.toString().endsWith("/discover")
        ? Response.json({ notes: [{ id: "missing", title: "Lost chart", updatedAt: 1 }], nextOffset: null, sort: "relevance" })
        : Response.json({ error: "Notes request failed." }, { status: 404 })) as unknown as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await waitFor(() => root.querySelector(".notes-row") !== null);
        root.querySelector<HTMLButtonElement>(".notes-row")!.click();
        await waitFor(() => root.querySelector(".notes-empty.notes-error") !== null);
        const error = root.querySelector<HTMLElement>(".notes-empty.notes-error")!;
        expect(error.getAttribute("role")).toBe("alert");
        expect(error.textContent).toBe("This note is no longer available. Choose another note or create one.");
    } finally {
        stop();
        globalThis.fetch = originalFetch;
        restore();
    }
});

test("a deleted note does not displace the open editor", async () => {
    const restore = installDOM();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        if (name === "library") return Response.json([]);
        if (name === "discover") return Response.json({ notes: [
            { id: "a", title: "Draft", updatedAt: 2 },
            { id: "missing", title: "Lost chart", updatedAt: 1 },
        ], next_cursor: null });
        if (name === "read" && JSON.parse(String(init?.body)).id === "missing") {
            return Response.json({ error: "Notes request failed." }, { status: 404 });
        }
        if (name === "read") return Response.json({ rev: 1, title: "Draft", text: "crow" });
        if (name === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (name === "editors") return Response.json({ pages: [], nextOffset: null });
        if (name === "editor-default") return Response.json({ editor: null });
        if (name === "backlinks") return Response.json({ backlinks: [], next_cursor: null });
        throw new Error(`Unexpected route ${name}`);
    }) as unknown as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await waitFor(() => root.querySelectorAll(".notes-row").length === 2);
        root.querySelectorAll<HTMLButtonElement>(".notes-row")[0]!.click();
        await waitFor(() => root.querySelector(".notes-editor-content .cm-content") !== null);
        const editor = root.querySelector(".notes-editor-content .cm-content");
        root.querySelectorAll<HTMLButtonElement>(".notes-row")[1]!.click();
        await waitFor(() => root.querySelector<HTMLElement>(".notes-error")?.hidden === false);
        expect(root.querySelector(".notes-editor-content .cm-content")).toBe(editor);
        expect(root.querySelector<HTMLElement>(".notes-error")!.textContent).toContain("Choose another note or create one.");
    } finally {
        stop();
        await new Promise(resolve => setTimeout(resolve, 0));
        globalThis.fetch = originalFetch;
        restore();
    }
});

test("an offline note list gives a recovery action", async () => {
    const restore = installDOM();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await waitFor(() => root.querySelector(".notes-loading") === null);
        const error = root.querySelector<HTMLElement>(".notes-error")!;
        expect(error.hidden).toBe(false);
        expect(error.textContent).toBe("Notes: Could not load notes. Check your connection and try again.");
    } finally {
        stop();
        globalThis.fetch = originalFetch;
        restore();
    }
});
