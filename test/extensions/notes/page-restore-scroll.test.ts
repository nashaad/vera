import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function waitFor(predicate: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    throw new Error("Timed out waiting for Notes page");
}

for (const sameNote of [true, false]) {
    test(`@core restoring a linked paragraph scrolls to its block in ${sameNote ? "the open note" : "another note"}`, async () => {
        const restoreDOM = installDOM();
        const originalFetch = globalThis.fetch;
        const originalScroll = EditorView.scrollIntoView;
        const scrollPositions: number[] = [];
        const requests: Array<{ name: string; body: Record<string, unknown> }> = [];
        const targetId = sameNote ? "source" : "target";
        const link = "[[Crow#^gold]]";
        const sourceText = `${link}\n\nOther words\n`;
        const targetText = "First paragraph\n\nLast paragraph\n";
        const before = sameNote ? sourceText : targetText;
        const restoredText = `Recovered treasure ^gold\n\n${before}`;
        let restored = false;
        Object.defineProperty(navigator, "platform", { configurable: true, value: "Linux" });
        EditorView.scrollIntoView = ((position: number, options?: Parameters<typeof originalScroll>[1]) => {
            scrollPositions.push(position);
            return originalScroll(position, options);
        }) as typeof EditorView.scrollIntoView;
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const name = String(input).split("/").at(-1)!;
            const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            requests.push({ name, body });
            let result: unknown;
            switch (name) {
                case "library": result = []; break;
                case "discover": result = { notes: [{ id: "source", title: sameNote ? "Crow" : "Map", updatedAt: 1 }], nextOffset: null, sort: "relevance" }; break;
                case "read": result = { title: body.id === "source" && !sameNote ? "Map" : "Crow", rev: body.id === targetId && restored ? 4 : 3, text: body.id === targetId ? (restored ? restoredText : before) : sourceText }; break;
                case "backlinks": result = { backlinks: [], next_cursor: null }; break;
                case "conflicts": result = { conflicts: [], next_before: null }; break;
                case "resolve-link": result = restored
                    ? { status: "resolved", id: targetId, title: "Crow", rev: 4, block_id: "gold", paragraph: 2, text: "Recovered treasure" }
                    : { status: "deleted", id: targetId, title: "Crow", block_id: "gold", rev: 2 }; break;
                case "restore-block":
                    restored = true;
                    result = { rev: 4, patch: [{ from: 0, to: 0, insert: "Recovered treasure ^gold\n\n" }] };
                    break;
                default: throw new Error(`Unexpected request: ${name}`);
            }
            return Response.json(result);
        }) as typeof fetch;
        const root = document.createElement("div");
        document.body.append(root);
        const stop = mount(root, { api: "/notes/", desktop: new FakeDesktop() });
        try {
            await waitFor(() => root.querySelector(".notes-row") !== null);
            (root.querySelector(".notes-row") as HTMLButtonElement).click();
            await waitFor(() => root.querySelector(".cm-editor") !== null);
            const source = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
            source.posAtCoords = () => 3;
            source.contentDOM.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
            await waitFor(() => Array.from(root.querySelectorAll("button")).some(button => button.textContent === "Restore"));
            (Array.from(root.querySelectorAll("button")).find(button => button.textContent === "Restore") as HTMLButtonElement).click();
            await waitFor(() => scrollPositions.length > 0);
            const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
            expect(editor.state.doc.toString()).toBe(restoredText);
            expect(editor.state.selection.main.head).toBe(0);
            expect(scrollPositions).toEqual([0]);
            expect(requests.filter(request => request.name === "restore-block").map(request => request.body)).toEqual([
                sameNote ? { id: targetId, block_id: "gold", base_rev: 3 } : { id: targetId, block_id: "gold" },
            ]);
            expect(requests.filter(request => request.name === "resolve-link")).toHaveLength(2);
            expect(requests.filter(request => request.name === "read").map(request => request.body.id)).toEqual(sameNote ? ["source"] : ["source", "target"]);
        } finally {
            stop();
            await new Promise(resolve => setTimeout(resolve, 0));
            globalThis.fetch = originalFetch;
            EditorView.scrollIntoView = originalScroll;
            restoreDOM();
        }
    });
}
