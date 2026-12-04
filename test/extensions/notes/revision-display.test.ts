import { expect, test } from "bun:test";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { HistoryView } from "../../../extensions/notes/browser/history-view.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("history revision row groups revision, author, kind and relative time", async () => {
    const restoreDOM = installDOM();
    const createdAt = Date.now() - 120_000;
    const api = {
        history: async () => ({ revisions: [{ rev: 8, author: "person", kind: "save", createdAt }], next_before: null }),
        revision: async () => ({ text: "Crow" }),
    } as unknown as NotesApi;
    const history = new HistoryView(api, "note_1", async () => {});
    document.body.append(history.element);
    try {
        history.open();
        await settle();
        const rows = history.element.querySelectorAll(".notes-history-row");
        expect(rows).toHaveLength(1);
        const row = rows[0]!;
        expect(row.querySelector("strong")?.textContent).toBe("rev 8");
        expect(row.querySelector(".notes-history-author")?.textContent).toBe("person · save");
        const time = row.querySelector<HTMLElement>(".notes-row-date")!;
        expect(time.textContent).toBe("2m");
        expect(time.title).toBe(new Date(createdAt).toLocaleString());
        expect(row.textContent).not.toContain("\n");
    } finally {
        history.destroy();
        restoreDOM();
    }
});
