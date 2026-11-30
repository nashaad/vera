import { afterEach, expect, test } from "bun:test";
import { NotesApi, NotesOfflineError, OFFLINE_MESSAGE } from "../../../extensions/notes/browser/api.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("@core only same-origin save and live fetch rejections become offline", async () => {
    const api = new NotesApi("/notes/");
    globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    await expect(api.head("note")).rejects.toMatchObject({ name: "NotesOfflineError", message: OFFLINE_MESSAGE });
    await expect(api.changes("note", 1)).rejects.toBeInstanceOf(NotesOfflineError);
    await expect(api.read("note", true)).rejects.toBeInstanceOf(NotesOfflineError);
    await expect(api.read("note")).rejects.toMatchObject({ name: "TypeError", message: "Failed to fetch" });
    await expect(api.rename("note", "title")).rejects.toMatchObject({ name: "TypeError", message: "Failed to fetch" });
    await expect(new NotesApi("https://outside.example/").head("note")).rejects.toMatchObject({ name: "TypeError", message: "Failed to fetch" });
    const warn = console.warn;
    console.warn = () => {};
    try {
        await expect(api.save("note", 1, "text")).rejects.toBeInstanceOf(NotesOfflineError);
    } finally { console.warn = warn; }
    const abort = new DOMException("Aborted", "AbortError");
    globalThis.fetch = (async () => { throw abort; }) as unknown as typeof fetch;
    await expect(api.head("note")).rejects.toBe(abort);
    globalThis.fetch = (async () => Response.json({ error: "bad request" }, { status: 400 })) as unknown as typeof fetch;
    await expect(api.head("note")).rejects.toMatchObject({ message: "bad request" });
    const application = new Error("application error");
    globalThis.fetch = (async () => { throw application; }) as unknown as typeof fetch;
    await expect(api.head("note")).rejects.toBe(application);
});
