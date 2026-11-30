import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { notesPageFixture } from "./page-fixture";

const browserPath = process.env.NOTES_TEST_BROWSER;

(browserPath ? test : test.skip)("Tab adds a table row and starts in its first cell", async () => {
    const directory = mkdtempSync(join(tmpdir(), "notes-table-tab-"));
    const store = NotesStore.open(join(directory, "notes.db"));
    const original = "| Bird | Thing |\n| --- | --- |\n| Crow | maps |\n\nAfter\n";
    const note = store.create({ title: "Table", text: original, author: "person" });
    store.create({ title: "Toolbar", text: original, author: "person" });
    const result = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    if (!result.success || !result.outputs[0]) throw new Error("Notes browser bundle failed");
    const bundle = await result.outputs[0].text();
    const css = await Bun.file("clients/annex/styles.css").text();
    const fixture = await notesPageFixture();
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const path = new URL(request.url).pathname.split("/").pop();
            if (path === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
            if (path === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
            if (path === "") return new Response(fixture, { headers: { "content-type": "text/html" } });
            if (request.method !== "POST") return new Response(null, { status: 404 });
            const body = await request.json() as { id: string; base_rev: number; text: string };
            if (path === "list") return Response.json(store.list());
            if (path === "read") {
                const doc = store.read(body.id)!;
                return Response.json({ title: doc.title, text: doc.text, rev: doc.headRev });
            }
            if (path === "save") return Response.json(store.save({ id: body.id, baseRev: body.base_rev, text: body.text, author: "person" }));
            const responses: Record<string, unknown> = {
                conflicts: { conflicts: [], next_before: null },
                backlinks: { backlinks: [], next_cursor: null },
                head: { rev: store.read(body.id)?.headRev ?? 1, image_version: 0, conflict_version: "0" },
                editors: { pages: [], nextOffset: null },
                "editor-default": { editor: null },
            };
            return path && path in responses ? Response.json(responses[path]) : Response.json({ error: path }, { status: 404 });
        },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const page = await browser.newPage();
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.getByRole("button", { name: /Table/ }).click();
        await page.locator(".cm-note-table-grid tbody tr:last-child td:last-child").click();
        await page.keyboard.press("Tab");
        const input = page.locator(".cm-note-table-input");
        expect(await input.getAttribute("aria-label")).toBe("Row 3, column 1");
        expect(await input.evaluate(element => element === document.activeElement)).toBe(true);
        await page.keyboard.type("Wren");
        await page.keyboard.press("Tab");
        expect(await input.getAttribute("aria-label")).toBe("Row 3, column 2");
        await page.keyboard.type("three words here");
        await page.keyboard.press("Shift+Tab");
        expect(await input.getAttribute("aria-label")).toBe("Row 3, column 1");
        expect(await input.inputValue()).toBe("Wren");
        await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+S`);
        await page.waitForFunction(() => document.querySelector(".notes-status")?.textContent === "Saved");
        expect(store.read(note.id)?.text).toBe("| Bird | Thing |\n| --- | --- |\n| Crow | maps |\n|  Wren|  three words here|\n\nAfter\n");

        await page.getByRole("button", { name: /Toolbar/ }).click();
        await page.locator(".cm-note-table-grid tbody tr:last-child td:last-child").click();
        await page.getByRole("button", { name: "Add row" }).click();
        expect(await input.getAttribute("aria-label")).toBe("Row 3, column 2");
        expect(await input.evaluate(element => element === document.activeElement)).toBe(true);
    } finally {
        try { await browser?.close(); } finally {
            server.stop(true);
            store.close();
            rmSync(directory, { recursive: true, force: true });
        }
    }
}, 30_000);
