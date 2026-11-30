import { afterEach, describe, expect, test } from "bun:test";
import { NotesApi, NotesApiError } from "../../../extensions/notes/browser/api.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

describe("Notes browser API", () => {
    test("encodes conflict updates and conflict requests", async () => {
        const calls: Array<{ url: string; body: unknown }> = [];
        globalThis.fetch = (async (url, init) => {
            calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
            return Response.json({ conflicts: [], next_before: null });
        }) as typeof fetch;
        const api = new NotesApi("/notes/");
        await api.save("note", 1, "head");
        await api.save("note", 2, "head", [{ id: 1, mine: "draft", foldIds: [2], deferMine: true }, { id: 3, mine: "other" }]);
        expect(await api.conflicts("note")).toEqual({ conflicts: [], next_before: null });
        await api.conflicts("note", "resolved");
        await api.resolve(1, "edited", "replacement");
        await api.resolve(1, "theirs");
        expect(calls).toEqual([
            { url: "/notes/save", body: { id: "note", base_rev: 1, text: "head" } },
            { url: "/notes/save", body: { id: "note", base_rev: 2, text: "head", conflict_updates: [{ id: 1, mine: "draft", fold_ids: [2], defer_mine: true }, { id: 3, mine: "other" }] } },
            { url: "/notes/conflicts", body: { id: "note", state: "open", limit: 50 } },
            { url: "/notes/conflicts", body: { id: "note", state: "resolved", limit: 50 } },
            { url: "/notes/resolve", body: { conflict: 1, choice: "edited", text: "replacement" } },
            { url: "/notes/resolve", body: { conflict: 1, choice: "theirs" } },
        ]);
    });

    test("preserves 409 details and existing error messages", async () => {
        globalThis.fetch = (async () => Response.json({ error: "paragraph_changed", current_text: "head" }, { status: 409 })) as unknown as typeof fetch;
        try {
            await new NotesApi("/").resolve(1, "mine");
            throw new Error("expected failure");
        } catch (error) {
            expect(error).toBeInstanceOf(NotesApiError);
            expect(error).toMatchObject({ message: "paragraph_changed", code: "paragraph_changed", currentText: "head" });
        }
        globalThis.fetch = (async () => Response.json({ error: "conflict_not_found" }, { status: 404 })) as unknown as typeof fetch;
        try {
            await new NotesApi("/").resolve(1, "mine");
            throw new Error("expected failure");
        } catch (error) {
            expect(error).toBeInstanceOf(NotesApiError);
            expect(error).toMatchObject({ message: "conflict_not_found", code: "conflict_not_found" });
        }
        globalThis.fetch = (async () => Response.json({}, { status: 500 })) as unknown as typeof fetch;
        await expect(new NotesApi("/").read("note")).rejects.toThrow("Notes request failed (500).");
    });
});
