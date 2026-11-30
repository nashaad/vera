import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { NoteSaveEditor } from "../../../extensions/notes/types.ts";
import { notesPageFixture } from "./page-fixture.ts";

interface NotesRequest {
    id: string;
    from: number;
    base_rev: number;
    text: string;
    editor: NoteSaveEditor;
}

const executablePath = process.env.NOTES_TEST_BROWSER;
const browserDescribe = executablePath ? describe : describe.skip;

browserDescribe("Notes browser save frequency", () => {
    let browser: Browser;
    beforeAll(async () => { browser = await chromium.launch({ executablePath, headless: true }); });
    afterAll(async () => { await browser.close(); });

    test("twelve seconds of continuous typing makes at most four saves and revisions", async () => {
        const directory = mkdtempSync(join(tmpdir(), "notes-save-rate-"));
        const store = NotesStore.open(join(directory, "notes.db"));
        const note = store.create({ title: "Save rate", text: "crow", author: "person" });
        const fixture = await notesPageFixture();
        const css = await Bun.file("clients/annex/styles.css").text();
        const bundle = await Bun.build({ entrypoints: [join(import.meta.dir, "../../../extensions/notes/browser/main.ts")], target: "browser" });
        if (!bundle.success || !bundle.outputs[0]) throw new Error("Notes bundle failed");
        const script = await bundle.outputs[0].text();
        let saves = 0;
        const server = Bun.serve({
            hostname: "127.0.0.1", port: 0,
            fetch: async request => {
                const url = new URL(request.url);
                if (url.pathname === "/") return new Response(fixture, { headers: { "content-type": "text/html" } });
                if (url.pathname === "/styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
                if (url.pathname === "/bundle.js") return new Response(script, { headers: { "content-type": "application/javascript" } });
                if (url.pathname === "/api/editors") return Response.json({ pages: [], nextOffset: null });
                if (url.pathname === "/api/editor-default") return Response.json({ editor: null });
                if (!url.pathname.startsWith("/api/")) return new Response("not found", { status: 404 });
                const body = request.method === "POST" ? await request.json() as NotesRequest : {} as NotesRequest;
                switch (url.pathname) {
                    case "/api/list": {
                        const list = store.list();
                        return Response.json({ notes: list.notes, next_cursor: list.nextCursor });
                    }
                    case "/api/read": {
                        const read = store.read(body.id)!;
                        return Response.json({ rev: read.headRev, title: read.title, text: read.text });
                    }
                    case "/api/head": return Response.json(store.headState(body.id));
                    case "/api/changes": return Response.json(store.changes(body.id, body.from));
                    case "/api/conflicts": return Response.json({ conflicts: [], next_before: null });
                    case "/api/backlinks": return Response.json({ backlinks: [], next_cursor: null });
                    case "/api/save":
                        saves++;
                        await Bun.sleep(5);
                        return Response.json(store.save({ id: body.id, baseRev: body.base_rev, text: body.text, editor: body.editor, author: "person" }));
                    default: return new Response("not found", { status: 404 });
                }
            },
        });
        const context = await browser.newContext();
        const page = await context.newPage();
        try {
            await page.goto(`http://127.0.0.1:${server.port}/`);
            await page.getByRole("button", { name: "Save rate", exact: false }).first().click();
            await page.locator(".cm-content").click();
            await page.keyboard.press("End");
            await page.keyboard.type("x".repeat(150), { delay: 80 });
            const expected = `crow${"x".repeat(150)}`;
            const deadline = Date.now() + 5000;
            while (store.read(note.id)!.text !== expected && Date.now() < deadline) await Bun.sleep(20);
            const saved = store.read(note.id)!;
            expect(saved.text).toBe(expected);
            expect(saves).toBeGreaterThanOrEqual(2);
            expect(saves).toBeLessThanOrEqual(4);
            expect(saved.headRev - note.headRev).toBe(saves);
        } finally {
            await context.close();
            server.stop(true);
            store.close();
            rmSync(directory, { recursive: true, force: true });
        }
    }, 30000);
});
