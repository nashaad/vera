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
