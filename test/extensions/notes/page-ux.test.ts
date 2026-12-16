import { expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function waitFor(check: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for Notes");
}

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
        if (name === "head" && JSON.parse(String(init?.body)).id === "missing") {
            return Response.json({ error: "Notes request failed." }, { status: 404 });
        }
        if (name === "head") return Response.json({ rev: 1, title: "Draft", text: "crow" });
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
        await waitFor(() => root.querySelector("iframe.notes-tab-editor") !== null);
        const editor = root.querySelector("iframe.notes-tab-editor");
        root.querySelectorAll<HTMLButtonElement>(".notes-row")[1]!.click();
        await waitFor(() => root.querySelector<HTMLElement>(".notes-error")?.hidden === false);
        expect(root.querySelector("iframe.notes-tab-editor")).toBe(editor);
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

test("a note deleted by another writer shows a notice and never blocks navigation", async () => {
    const restore = installDOM();
    const originalFetch = globalThis.fetch;
    let gone = false;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (name === "library") return Response.json([]);
        if (name === "discover") return Response.json({ notes: [
            { id: "a", title: "Doomed", updatedAt: 2 },
            { id: "b", title: "Other", updatedAt: 1 },
        ], next_cursor: null });
        if (name === "head" && body.id === "a" && gone) return Response.json({ error: "note not found" }, { status: 404 });
        if (name === "head") return Response.json({ rev: 1, title: body.id === "a" ? "Doomed" : "Other", text: "" });
        if (name === "create") return Response.json({ id: "c", headRev: 1 });
        if (name === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (name === "editors") return Response.json({ pages: [], nextOffset: null });
        if (name === "editor-default") return Response.json({ editor: null });
        if (name === "backlinks") return Response.json({ backlinks: [], next_cursor: null });
        return Response.json({});
    }) as unknown as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    try {
        await waitFor(() => root.querySelectorAll(".notes-row").length === 2);
        root.querySelectorAll<HTMLButtonElement>(".notes-row")[0]!.click();
        await waitFor(() => root.querySelector("iframe.notes-tab-editor") !== null);
        const frame = root.querySelector("iframe.notes-tab-editor") as HTMLIFrameElement;
        (frame.contentWindow as unknown as Record<string, unknown>).noteTab = {
            flush: async () => false, text: () => "kept text", context: () => "", dispose() {},
        };
        gone = true;
        root.querySelectorAll<HTMLButtonElement>(".notes-row")[1]!.click();
        await waitFor(() => root.querySelector(".notes-deleted") !== null);
        const banner = root.querySelector<HTMLElement>(".notes-deleted")!;
        expect(banner.textContent).toContain("This note was deleted");
        expect(banner.textContent).toContain("Save as new note");
        root.querySelectorAll<HTMLButtonElement>(".notes-row")[1]!.click();
        await waitFor(() => root.querySelector(".notes-deleted") === null && root.querySelector("iframe.notes-tab-editor") !== null);
        expect(root.querySelector<HTMLInputElement>("input.notes-title")!.value).toBe("Other");
    } finally {
        stop();
        await new Promise(resolve => setTimeout(resolve, 0));
        globalThis.fetch = originalFetch;
        restore();
    }
});
