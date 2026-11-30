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
        if (name === "list") return Response.json({ notes: [{ id: NOTE_ID, title: "Chart", updatedAt: 1 }], next_cursor: null });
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
        document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
        expect(upload.getAttribute("aria-expanded")).toBe("false");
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
        document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
        expect(more.getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement).toBe(more);
    } finally {
        stop();
        await new Promise(resolve => setTimeout(resolve, 10));
        globalThis.fetch = originalFetch;
        restore();
    }
});
