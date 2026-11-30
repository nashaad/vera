import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NoteLinks } from "../../../extensions/notes/browser/links.ts";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

async function settle(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 0));
}

describe("Notes links", () => {
    let restoreDOM: () => void;
    let links: NoteLinks;
    beforeEach(() => { restoreDOM = installDOM(); });
    afterEach(() => { links?.destroy(); restoreDOM(); });

    test("opens targets and shows unresolved or deleted targets with restore", async () => {
        const opened: Array<[string, number | null]> = [];
        const restored: string[] = [];
        let wasRestored = false;
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            resolveLink: async (target: string) => target === "missing" ? { status: "missing" }
                : target === "duplicate" ? { status: "ambiguous" }
                : target === "deleted" && !wasRestored ? { status: "deleted", id: "note_a", title: "Crow", block_id: "abc123", rev: 3 }
                : { status: "resolved", id: "note_a", title: "Crow", paragraph: 2, text: "Crow sails" },
            restoreBlock: async (id: string, block: string) => { restored.push(`${id}:${block}`); wasRestored = true; return { rev: 4 }; },
        } as unknown as NotesApi;
        links = new NoteLinks(api, "note_b", (id, paragraph) => opened.push([id, paragraph]), () => {});
        document.body.append(links.backlinks);
        links.follow("found");
        await settle();
        expect(opened).toEqual([["note_a", 2]]);
        links.follow("missing");
        await settle();
        expect(document.body.textContent).toContain("Missing link target");
        links.follow("duplicate");
        await settle();
        expect(document.body.textContent).toContain("Several notes share the title");
        links.follow("deleted");
        await settle();
        expect(document.body.textContent).toContain("Deleted in rev 3");
        const button = Array.from(document.body.querySelectorAll("button")).find(item => item.textContent === "Restore");
        button!.click();
        await settle();
        expect(restored).toEqual(["note_a:abc123"]);
        expect(opened.at(-1)).toEqual(["note_a", 2]);
    });

    test("bounds pending embed requests and skips detached widgets", async () => {
        const finish: Array<() => void> = [];
        let requests = 0;
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            resolveLink: () => {
                requests++;
                return new Promise(resolve => finish.push(() => resolve({ status: "missing" })));
            },
        } as unknown as NotesApi;
        links = new NoteLinks(api, "note_a", () => {}, () => {});
        links.embed("detached");
        await settle();
        expect(requests).toBe(0);
        const embeds = Array.from({ length: 55 }, () => links.embed("Crow"));
        document.body.append(...embeds);
        await settle();
        expect(requests).toBe(50);
        expect(embeds[50]!.textContent).toBe("Too many open embeds.");
        for (const resolve of finish) resolve();
        await settle();
    });

    test("coalesces backlink refreshes while a request is pending", async () => {
        const pending: Array<(page: { backlinks: Array<{ id: string; title: string; text: string; paragraph: number; updated_at: number }>; next_cursor: null }) => void> = [];
        const api = {
            backlinks: () => new Promise(resolve => pending.push(resolve)),
        } as unknown as NotesApi;
        links = new NoteLinks(api, "note_a", () => {}, () => {});
        document.body.append(links.backlinks);
        links.refreshBacklinks();
        links.refreshBacklinks();
        expect(pending).toHaveLength(1);
        pending[0]!({ backlinks: [{ id: "note_old", title: "Old", text: "Old", paragraph: 0, updated_at: 1 }], next_cursor: null });
        await settle();
        expect(pending).toHaveLength(2);
        expect(links.backlinks.textContent).not.toContain("Old");
        pending[1]!({ backlinks: [{ id: "note_new", title: "New", text: "New", paragraph: 0, updated_at: 2 }], next_cursor: null });
        await settle();
        expect(links.backlinks.textContent).toContain("New");
    });

    test("renders read-only embeds, missing placeholders and paged backlinks", async () => {
        const calls: unknown[] = [];
        const cursor = { updated_at: 4, id: "note_b", paragraph: 1 };
        const api = {
            backlinks: async (_id: string, current: unknown) => {
                calls.push(current);
                return current === null
                    ? { backlinks: [{ id: "note_b", title: "Crow", text: "First link", paragraph: 1, updated_at: 4 }], next_cursor: cursor }
                    : { backlinks: [{ id: "note_c", title: "Raven", text: "Next link", paragraph: 2, updated_at: 3 }], next_cursor: null };
            },
            resolveLink: async (target: string) => target === "missing" ? { status: "missing" }
                : { status: "resolved", id: "note_a", title: "Crow", paragraph: 0, text: "Sails north" },
        } as unknown as NotesApi;
        links = new NoteLinks(api, "note_a", () => {}, () => {});
        const embed = links.embed("found");
        const missing = links.embed("missing");
        document.body.append(links.backlinks, embed, missing);
        await settle();
        expect(embed.textContent).toContain("Sails north");
        expect(embed.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
        expect(missing.textContent).toContain("Missing link target");
        expect(links.backlinks.textContent).toContain("First link");
        Array.from(links.backlinks.querySelectorAll("button")).find(item => item.textContent === "Next page")!.click();
        await settle();
        expect(calls).toEqual([null, cursor]);
        expect(links.backlinks.textContent).toContain("Next link");
        expect(links.backlinks.textContent).not.toContain("First link");
    });
});
