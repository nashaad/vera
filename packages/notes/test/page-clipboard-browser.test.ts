import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { notesPageFixture } from "./page-fixture";

const browserPath = process.env.NOTES_TEST_BROWSER;

(browserPath ? test : test.skip)("Notes reports image-only paste without blocking mixed clipboard text", async () => {
    const directory = mkdtempSync(join(tmpdir(), "notes-clipboard-"));
    const store = NotesStore.open(join(directory, "notes.db"));
    const note = store.create({ title: "Chart", text: "start", author: "person" });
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
                head: { rev: store.read(note.id)!.headRev, image_version: 0, conflict_version: "0" },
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
        await page.getByRole("button", { name: /Chart/ }).click();
        const editor = page.locator(".cm-content");
        await editor.click();
        await page.keyboard.press("End");
        const paste = async (text: string, includeImage: boolean) => editor.evaluate((element, value) => {
            const data = new DataTransfer();
            if (value.text) data.setData("text/plain", value.text);
            if (value.includeImage) data.items.add(new File(["image"], "chart.png", { type: "image/png" }));
            element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
        }, { text, includeImage });
        await paste("", true);
        expect(await page.locator(".notes-status").textContent()).toBe("Images can't be pasted yet. Use Upload to add an image.");
        expect(await editor.textContent()).toBe("start");
        await paste(" mixed", true);
        expect(await editor.textContent()).toBe("start mixed");
        await paste(" text", false);
        expect(await editor.textContent()).toBe("start mixed text");
        await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+S`);
        await page.waitForFunction(() => document.querySelector(".notes-status")?.textContent === "Saved");
        expect(store.read(note.id)?.text).toBe("start mixed text");
    } finally {
        try { await browser?.close(); } finally {
            server.stop(true);
            store.close();
            rmSync(directory, { recursive: true, force: true });
        }
    }
}, 30_000);
