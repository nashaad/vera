import { expect, test } from "bun:test";
import { NotesApi, NotesRequestError } from "../../../extensions/notes/browser/api.ts";

test("block ID and paragraph restore preserve stale paragraph error and current text", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "paragraph_changed", current_text: "Current paragraph" }), {
        status: 409, headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
    try {
        const api = new NotesApi("/notes/");
        for (const request of [() => api.blockId("note_a", 1, 0), () => api.restoreBlock("note_a", "abc123", 1)]) {
            try {
                await request();
                throw new Error("Expected refusal");
            } catch (error) {
                expect(error).toBeInstanceOf(NotesRequestError);
                expect((error as NotesRequestError).code).toBe("paragraph_changed");
                expect((error as NotesRequestError).currentText).toBe("Current paragraph");
                expect((error as Error).message).toContain("paragraph changed");
            }
        }
    } finally {
        globalThis.fetch = original;
    }
});
