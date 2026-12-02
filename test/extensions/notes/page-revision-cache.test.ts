import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { mount } from "../../../extensions/notes/browser/main.ts";
import type { NoteConflict } from "../../../extensions/notes/types.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function settle(): Promise<void> {
    for (let i = 0; i < 100; i++) await Promise.resolve();
}

function conflict(id: number, rev: number, at: number, kept: string): NoteConflict {
    return { id, doc: "crow", rev, at, kept, base: kept, mine: `draft ${id}`,
        suggested: null, author: "person", state: "open", createdAt: id };
}

test("opening a note caches interleaved revisions and leaves failed revisions unanchored", async () => {
    const restoreDOM = installDOM();
    const originalFetch = globalThis.fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const text = "first crow\n\nsecond crow\n\nthird crow\n\nfourth crow\n";
    const rows = [
        conflict(1, 1, 0, "first crow"),
        conflict(2, 2, 2, "second crow"),
        conflict(3, 1, 4, "third crow"),
        conflict(4, 3, 6, "fourth crow"),
        conflict(5, 2, 6, "fourth crow"),
        conflict(6, 3, 0, "first crow"),
        conflict(7, 4, 6, "fourth crow"),
    ];
    const calls: number[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const action = String(input).split("/").pop();
        const body = JSON.parse(String(init?.body));
        if (action === "library") return Response.json([]);
        if (action === "discover") return Response.json({ notes: [{ id: "crow", title: "Chart", kind: "markdown", headRev: 4, bytes: text.length, createdAt: 1, updatedAt: 1, deletedAt: null }], nextOffset: null, sort: "relevance" });
        if (action === "read") return Response.json({ rev: 4, title: "Chart", text });
        if (action === "conflicts") return Response.json({ conflicts: rows, next_before: null });
        if (action === "revision") {
            calls.push(body.rev);
            if (body.rev === 3) return Response.json({ error: "missing revision" }, { status: 404 });
            return Response.json({ text });
        }
        if (action === "head") return Response.json({ rev: 4, title: "Chart", image_version: 0, conflict_version: "0" });
        throw new Error(`Unexpected request: ${action}`);
    }) as typeof fetch;
    const stop = mount(root, { api: "/notes/", desktop: new FakeDesktop() });
    try {
        await settle();
        root.querySelector<HTMLButtonElement>(".notes-row")!.click();
        await settle();
        expect(calls).toEqual([1, 2, 3]);
        expect(root.querySelector<HTMLElement>(".notes-error")!.hidden).toBe(true);
        const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!);
        expect(editor).toBeDefined();
        expect(editor!.state.doc.toString()).toBe(text);
        const boxes = Array.from(root.querySelectorAll<HTMLElement>(".notes-conflict-box"));
        expect(boxes).toHaveLength(7);
        for (const id of [4, 6]) {
            const box = boxes.find(item => item.textContent!.includes(`draft ${id}`))!;
            expect(box.textContent).toContain("This conflict cannot be located");
            expect(Array.from(box.querySelectorAll("button")).find(button => button.textContent === "Use mine")!.disabled).toBe(true);
        }
        for (const [id, line] of [[1, "first crow"], [2, "second crow"], [3, "third crow"], [5, "fourth crow"], [7, "fourth crow"]] as const) {
            const box = boxes.find(item => item.textContent!.includes(`draft ${id}`))!;
            expect(box.textContent).not.toContain("This conflict cannot be located");
            let previous = box.parentElement?.previousElementSibling;
            while (previous?.classList.contains("notes-conflict-wrapper")) previous = previous.previousElementSibling;
            expect(previous?.textContent).toBe(line);
        }
    } finally {
        stop();
        await settle();
        globalThis.fetch = originalFetch;
        restoreDOM();
    }
});
