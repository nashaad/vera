import { expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function settle(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 20));
}

test("upload warnings remain visible for new and open notes and clear on navigation", async () => {
    const restoreDOM = installDOM();
    const originalFetch = globalThis.fetch;
    let uploads = 0;
    const source = "---\nmetadata\n---\nCrow sails";
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        let result: unknown;
        if (name === "list") result = { notes: [{ id: "other", title: "Other", updatedAt: 1 }], next_cursor: null };
        else if (name === "upload-start") result = { uploadId: "upload" };
        else if (name === "upload-finish") {
            uploads++;
            result = { note: { id: "uploaded" }, warnings: [`Warning ${uploads}`], result: {
                rev: 2, merged: true, patch: [{ from: 0, to: 17, insert: "" }], conflicts: [],
                ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] }, broken_links: [], broken_links_total: 0,
            } };
        } else if (name === "read") result = { rev: 1, title: body.id === "other" ? "Other" : "Crow", text: "Old" };
        else if (name === "conflicts") result = { conflicts: [], next_before: null };
        else if (name === "backlinks") result = { backlinks: [], next_cursor: null };
        else if (name === "editors") result = { pages: [], nextOffset: null };
        else if (name === "editor-default") result = { editor: null };
        else if (name === "head") result = { rev: 2, image_version: 0 };
        else if (name === "changes") result = { rev: 2, text: "Crow sails", marks: [] };
        else if (name === "save") result = { rev: 3, merged: false, patch: null, conflicts: [] };
        else throw new Error(`Unexpected request: ${name}`);
        return Response.json(result);
    }) as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
    const pick = async (index: number) => {
        const input = root.querySelectorAll<HTMLInputElement>('input[type="file"]')[index]!;
        Object.defineProperty(input, "files", { configurable: true, value: [new File([source], "crow.md")] });
        input.dispatchEvent(new window.Event("change"));
        await settle();
        await settle();
    };
    try {
        await settle();
        await pick(0);
        expect(root.textContent).toContain("Warning 1");
        expect(root.textContent).not.toContain("Upload failed");
        await pick(2);
        expect(root.textContent).toContain("Warning 2");
        expect(root.textContent).not.toContain("Warning 1");
        expect(root.querySelector(".cm-content")?.textContent).toContain("Crow sails");
        expect(root.textContent).not.toContain("Upload failed");
        const other = [...root.querySelectorAll(".notes-row")].find(row => row.textContent?.includes("Other")) as HTMLButtonElement;
        other.click();
        await settle();
        expect(root.textContent).not.toContain("Warning 2");
    } finally {
        stop();
        await settle();
        globalThis.fetch = originalFetch;
        restoreDOM();
    }
});
