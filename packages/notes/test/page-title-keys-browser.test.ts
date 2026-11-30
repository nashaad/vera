import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { notesPageFixture } from "./page-fixture";

const browserPath = process.env.NOTES_TEST_BROWSER;

async function waitFor(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + 5000;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error("Timed out waiting for the note");
        await Bun.sleep(20);
    }
}

(browserPath ? test : test.skip)("@core title keys save or cancel and focus the visible note panel", async () => {
    const result = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    if (!result.success || !result.outputs[0]) throw new Error("Notes browser bundle failed");
    const bundle = await result.outputs[0].text();
    const css = await Bun.file("clients/annex/styles.css").text();
    const fixture = await notesPageFixture();
    const directory = mkdtempSync(join(tmpdir(), "notes-title-keys-"));
    const store = NotesStore.open(join(directory, "notes.db"));
    const note = store.create({ title: "Chart", text: "crow and sea\n", author: "person" });
    let emptyHistory = false;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const path = new URL(request.url).pathname.split("/").pop();
            if (path === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
            if (path === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
            if (path === "") return new Response(fixture, { headers: { "content-type": "text/html" } });
            const body = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
            const id = String(body.id);
            const current = store.read(note.id)!;
            if (path === "list") return Response.json({ notes: [{ id: note.id, title: current.title, updatedAt: current.updatedAt }], next_cursor: null });
            if (path === "read") return Response.json({ title: current.title, text: current.text, rev: current.headRev });
            if (path === "head") return Response.json(store.headState(id));
            if (path === "changes") return Response.json(store.changes(id, Number(body.from)));
            if (path === "rename") { store.rename(id, String(body.title)); return Response.json({}); }
            if (path === "save") return Response.json(store.save({ id, baseRev: Number(body.base_rev), text: String(body.text), author: "person" }));
            if (path === "history") return Response.json(emptyHistory ? { revisions: [], next_before: null } : store.history(id));
            if (path === "revision") return Response.json({ text: store.revision(id, Number(body.rev)) });
            const data: Record<string, unknown> = {
                conflicts: { conflicts: [], next_before: null }, backlinks: { backlinks: [], next_cursor: null },
                "broken-links": { links: [], next_cursor: null }, editors: { pages: [], nextOffset: null },
                "editor-default": { editor: null },
            };
            return path && path in data ? Response.json(data[path]) : Response.json({ error: path }, { status: 404 });
        },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const page = await browser.newPage();
        page.setDefaultTimeout(5000);
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.locator(".notes-row", { hasText: "Chart" }).click();
        const title = page.locator(".notes-title");
        const editor = page.locator(".notes-editor .cm-content");
        await title.fill("Sailing chart");
        await title.press("Enter");
        await waitFor(() => store.read(note.id)?.title === "Sailing chart");
        expect(await editor.evaluate(element => element === document.activeElement)).toBe(true);
        expect(await page.evaluate(() => window.getSelection()?.anchorOffset)).toBe(0);
        await page.keyboard.insertText("First ");
        await waitFor(() => store.read(note.id)?.text === "First crow and sea\n");

        await title.fill("Discard this");
        await title.press("Escape");
        expect(await title.inputValue()).toBe("Sailing chart");
        expect(store.read(note.id)?.title).toBe("Sailing chart");
        expect(await editor.evaluate(element => element === document.activeElement)).toBe(true);
        expect(await page.evaluate(() => window.getSelection()?.anchorOffset)).toBe(0);

        await title.fill("Composing");
        await title.evaluate(element => element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })));
        expect(await title.evaluate(element => element === document.activeElement)).toBe(true);
        expect(store.read(note.id)?.title).toBe("Sailing chart");
        await title.press("Escape");

        await page.locator(".notes-tabs button", { hasText: "History" }).click();
        const currentRow = page.locator(".notes-history-row[aria-current='true']");
        await currentRow.waitFor();
        await title.fill("History title");
        await title.press("Enter");
        await waitFor(() => store.read(note.id)?.title === "History title");
        await page.locator(".notes-row", { hasText: "History title" }).waitFor();
        expect(await currentRow.evaluate(element => element === document.activeElement)).toBe(true);
        await title.fill("Cancelled history title");
        await title.press("Escape");
        expect(await title.inputValue()).toBe("History title");
        expect(await currentRow.evaluate(element => element === document.activeElement)).toBe(true);

        await page.locator(".notes-tabs button", { hasText: "Note" }).click();
        emptyHistory = true;
        await page.locator(".notes-tabs button", { hasText: "History" }).click();
        await page.getByText("No revisions yet.").waitFor();
        await title.fill("No rows");
        await title.press("Enter");
        await page.locator(".notes-row", { hasText: "No rows" }).waitFor();
        expect(await page.locator(".notes-tabs button", { hasText: "Note" }).evaluate(element => element === document.activeElement)).toBe(true);
        await title.fill("Cancelled no rows");
        await title.press("Escape");
        expect(await title.inputValue()).toBe("No rows");
        expect(await page.locator(".notes-tabs button", { hasText: "Note" }).evaluate(element => element === document.activeElement)).toBe(true);
    } finally {
        try { await browser?.close(); } finally { server.stop(true); store.close(); rmSync(directory, { recursive: true, force: true }); }
    }
}, 30_000);
