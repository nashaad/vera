import { expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { NotesApi, OFFLINE_MESSAGE } from "../../../extensions/notes/browser/api.ts";
import { NoteView } from "../../../extensions/notes/browser/note-view.ts";
import { mount } from "../../../extensions/notes-source/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

async function waitFor(check: () => boolean): Promise<void> {
    for (let i = 0; i < 400; i++) {
        if (check()) return;
        await Bun.sleep(10);
    }
    throw new Error("Timed out waiting for editor status");
}

for (const source of [false, true]) {
    test(`${source ? "Markdown source" : "Vera"} editor shows offline and retries without input`, async () => {
        const restore = installDOM();
        const oldFetch = globalThis.fetch;
        const oldWarn = console.warn;
        let close: (() => void) | undefined;
        let online = false;
        let headOnline = false;
        let saved = "crow";
        const id = "note_00000000000000000000000000";
        try {
            console.warn = () => {};
            window.history.replaceState(null, "", `?note=${id}`);
            globalThis.fetch = (async (input, init) => {
                const name = String(input).split("/").at(-1);
                const body = JSON.parse(String(init?.body ?? "{}"));
                if (name === "read") return Response.json({ rev: 1, title: "Crow", text: "crow" });
                if (name === "head") {
                    if (!headOnline) throw new TypeError("Failed to fetch");
                    return Response.json({ rev: saved === "crow" ? 1 : 2, title: "Crow", image_version: 0, conflict_version: "0" });
                }
                if (name === "save") {
                    if (!online) throw new TypeError("Failed to fetch");
                    saved = body.text ?? "crow sails";
                    return Response.json({ rev: 2, patch: null, conflicts: [], broken_links: [], broken_links_total: 0, ids: { aliases: [], deletedIds: [], strippedIds: [], duplicates: [] } });
                }
                if (name === "backlinks") return Response.json({ backlinks: [], next_cursor: null });
                throw new Error(`Unexpected request ${name}`);
            }) as typeof fetch;
            const root = document.createElement("div");
            document.body.append(root);
            if (source) close = mount(root, { api: "/notes/" });
            else {
                const view = new NoteView(new NotesApi("/notes/"), id, { rev: 1, title: "Crow", text: "crow" }, () => {}, new FakeDesktop());
                root.append(view.element);
                close = () => view.destroy();
            }
            await waitFor(() => root.querySelector(".cm-editor") !== null);
            await waitFor(() => root.textContent?.includes(OFFLINE_MESSAGE) === true);
            const editor = EditorView.findFromDOM(root.querySelector(".cm-editor")!)!;
            editor.dispatch({ changes: { from: 4, insert: " sails" } });
            await waitFor(() => root.textContent?.includes(OFFLINE_MESSAGE) === true && editor.state.doc.toString() === "crow sails");
            await Bun.sleep(900);
            expect(root.textContent).toContain(OFFLINE_MESSAGE);
            headOnline = true;
            await Bun.sleep(1100);
            expect(root.textContent).toContain(OFFLINE_MESSAGE);
            online = true;
            await waitFor(() => saved === "crow sails" && root.textContent?.includes("Saved") === true);
            expect(editor.state.doc.toString()).toBe("crow sails");
        } finally {
            close?.();
            globalThis.fetch = oldFetch;
            console.warn = oldWarn;
            restore();
        }
    });
}
