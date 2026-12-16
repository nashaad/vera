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

    test("retries a failed keepalive save as an ordinary request", async () => {
        const calls: RequestInit[] = [];
        const warnings: unknown[][] = [];
        const originalWarn = console.warn;
        console.warn = (...args) => { warnings.push(args); };
        globalThis.fetch = (async (_url, init) => {
            calls.push(init!);
            if (calls.length === 1) throw new TypeError("keepalive unavailable");
            return Response.json({ rev: 2, patch: null, conflicts: [] });
        }) as typeof fetch;
        try {
            await new NotesApi("/notes/").save("note", 1, "crow é", [{ id: 5, mine: "draft" }]);
            expect(calls.map(call => call.keepalive)).toEqual([true, undefined]);
            expect(calls[1]!.body).toBe(calls[0]!.body);
            expect(JSON.parse(String(calls[1]!.body))).toEqual({
                id: "note", base_rev: 1, text: "crow é", conflict_updates: [{ id: 5, mine: "draft" }],
            });
            expect(warnings).toHaveLength(1);
        } finally {
            console.warn = originalWarn;
        }
    });

    test("@core ordinary saves use keepalive only when the full UTF-8 body fits", async () => {
        const calls: RequestInit[] = [];
        globalThis.fetch = (async (_url, init) => {
            calls.push(init!);
            return Response.json({ rev: 2, patch: null, conflicts: [] });
        }) as typeof fetch;
        const api = new NotesApi("/notes/");
        const updates = [{ id: 5, mine: "é" }];
        await api.save("note", 1, "", updates);
        const overhead = new TextEncoder().encode(String(calls[0]!.body)).length;
        await api.save("note", 1, "x".repeat(65536 - overhead), updates);
        await api.save("note", 1, "x".repeat(65537 - overhead), updates);
        expect(calls.map(call => call.keepalive)).toEqual([true, true, undefined]);
    });

    test("@core an aborted save does not retry as an ordinary fetch", async () => {
        const controller = new AbortController();
        const calls: RequestInit[] = [];
        globalThis.fetch = ((_url, init) => {
            calls.push(init!);
            return new Promise((_resolve, reject) => {
                init!.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
            });
        }) as typeof fetch;
        const saving = new NotesApi("/notes/").save("note", 1, "text", [], controller.signal);
        controller.abort();
        await expect(saving).rejects.toMatchObject({ name: "AbortError" });
        expect(calls).toHaveLength(1);
        expect(calls[0]!.signal).toBe(controller.signal);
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

test("note tag calls send the library actions for one note", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    globalThis.fetch = (async (url, init) => {
        calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return Response.json(calls.length === 1 ? ["chart", "survey"] : {});
    }) as typeof fetch;
    const api = new NotesApi("/notes/");
    expect(await api.noteTags("note")).toEqual(["chart", "survey"]);
    await api.addTag("note", "survey");
    await api.removeTag("note", "chart");
    expect(calls).toEqual([
        { url: "/notes/library", body: { action: "noteTags", id: "note" } },
        { url: "/notes/library", body: { action: "tag", id: "note", tag: "survey" } },
        { url: "/notes/library", body: { action: "untag", id: "note", tag: "chart" } },
    ]);
});
