import { expect, test } from "bun:test";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";

test("editor discovery rejects oversized pages and nonprogressing offsets", async () => {
    const original = globalThis.fetch;
    try {
        const api = new NotesApi("http://localhost/");
        globalThis.fetch = (async () => Response.json({ pages: Array.from({ length: 101 }, () => ({})), nextOffset: null })) as unknown as typeof fetch;
        await expect(api.editors()).rejects.toThrow("Invalid editor list");
        globalThis.fetch = (async () => Response.json({ pages: [], nextOffset: 0 })) as unknown as typeof fetch;
        await expect(api.editors()).rejects.toThrow("Invalid or oversized editor list");
    } finally {
        globalThis.fetch = original;
    }
});
