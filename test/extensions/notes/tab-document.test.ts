import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { TabDocument } from "../../../extensions/notes/browser/tab-document.ts";
import { isNotesRequestName } from "../../../extensions/notes/request-names.ts";
import { openNotes } from "../../../extensions/notes/runtime.ts";

test("@core restoring from tab history writes a revision only to the selected note", async () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-tab-history-"));
    const runtime = openNotes(dir);
    const original = globalThis.fetch;
    const origin = { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" } as const;
    try {
        globalThis.fetch = (async (url: string | Request | URL, init?: RequestInit) => {
            const route = new URL(String(url)).pathname.slice(1);
            if (!isNotesRequestName(route)) throw new Error(route);
            const body = JSON.parse(String(init?.body));
            return Response.json(await runtime.handle(route, body, { origin, signal: new AbortController().signal }));
        }) as typeof fetch;
        const api = new NotesApi("http://localhost/");
        const first = new TabDocument(api, (await api.create()).id);
        const second = new TabDocument(api, (await api.create()).id);
        const opened = await first.read();
        await first.save(opened.headRev, "Harbor");
        const saved = await first.read();
        expect(saved.text).toBe("Harbor");
        expect(saved.version).toBeGreaterThan(opened.version);
        expect((await first.read()).version).toBe(saved.version);
        expect((await first.history()).map(row => row.rev)).toContain(opened.headRev);
        await first.restore(opened.headRev);
        expect((await first.read()).text).toBe(opened.text);
        expect((await first.read()).headRev).toBeGreaterThan(saved.headRev);
        expect((await second.history()).length).toBe(1);
    } finally {
        globalThis.fetch = original;
        runtime.dispose();
        rmSync(dir, { recursive: true, force: true });
    }
});
