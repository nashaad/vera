import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { notesPageFixture } from "./page-fixture";

const browserPath = process.env.NOTES_TEST_BROWSER;
const notes = Array.from({ length: 50 }, (_, index) => ({
    id: `note-${index}`,
    title: `Crow note ${String(index).padStart(2, "0")}`,
    updatedAt: 1,
}));
const text = Array.from({ length: 100 }, (_, index) => `Paragraph ${index} has a long passage about the crow and the harbor.`).join("\n\n");

(browserPath ? test : test.skip)("Notes layout, menus, keyboard navigation and switching in a browser", async () => {
    const result = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    if (!result.success || !result.outputs[0]) throw new Error("Notes browser bundle failed");
    const bundle = await result.outputs[0].text();
    const css = await Bun.file("clients/annex/styles.css").text();
    const fixture = await notesPageFixture();
    let releaseGate: (() => void) | undefined;
    let gateRequested = false;
    let delaySwitch = false;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const path = new URL(request.url).pathname.split("/").pop();
            if (path === "editor") return new Response(Bun.file("extensions/notes/editor.html"));
            if (path === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
            if (path === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
            if (path === "") return new Response(fixture, { headers: { "content-type": "text/html" } });
            const body = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
            if (path === "head" && body.id === "note-1" && delaySwitch) {
                await new Promise<void>(resolve => {
                    releaseGate = resolve;
                    gateRequested = true;
                });
            }
            const data: Record<string, unknown> = {
                discover: { notes: notes.map(note => ({ ...note, snippet: "", folder: null })), nextOffset: null, sort: "relevance" },
                library: [],
                read: { rev: 2, title: notes.find(note => note.id === body.id)?.title ?? "Crow note", text },
                conflicts: { conflicts: [], next_before: null },
                backlinks: { backlinks: [{ id: "other", title: "Harbor backlink", paragraph: 0, block_id: null, rev: 1, text: "Linked to the crow", updated_at: 1 }], next_cursor: null },
                "broken-links": { links: [], next_cursor: null },
                head: { rev: 2, title: notes.find(note => note.id === body.id)?.title ?? "Crow note", image_version: 0, conflict_version: "0" },
                editors: { pages: [], nextOffset: null },
                "editor-default": { editor: null },
                history: { revisions: [{ rev: 2, author: "Crow", kind: "save", createdAt: 1 }, { rev: 1, author: "Crow", kind: "create", createdAt: 1 }], next_before: null },
                revision: { text: body.rev === 1 ? "Old harbor text" : "New harbor text with a longer passage" },
            };
            return path && path in data ? Response.json(data[path]) : Response.json({ error: path }, { status: 404 });
        },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        await page.goto(`http://127.0.0.1:${server.port}/`);
        const rows = page.locator(".notes-list .notes-row");
        await rows.first().click();
        const frame = page.frameLocator("iframe.notes-tab-editor");
        await frame.locator(".cm-content").waitFor();
        for (const width of [1200, 720, 360]) {
            await page.setViewportSize({ width, height: 900 });
            const toggle = frame.getByRole("button", { name: "Note menu" });
            await toggle.click();
            expect(await frame.getByRole("button", { name: "Edit as Markdown" }).isVisible()).toBe(true);
            expect(await frame.getByText("Theme", { exact: true }).count()).toBe(0);
            await frame.getByRole("button", { name: "History" }).click();
            await frame.getByRole("heading", { name: "History" }).waitFor();
            const dialog = await frame.locator("dialog").boundingBox();
            expect(dialog!.x).toBeGreaterThanOrEqual(0);
            expect(dialog!.x + dialog!.width).toBeLessThanOrEqual(width + 1);
            await frame.getByRole("button", { name: "Close" }).click();
        }
        await page.setViewportSize({ width: 1200, height: 900 });
        await rows.first().focus();
        await page.keyboard.press("ArrowDown");
        expect(await rows.nth(1).evaluate(element => element === document.activeElement)).toBe(true);
        delaySwitch = true;
        await page.keyboard.press("Enter");
        const deadline = Date.now() + 5000;
        while (!gateRequested && Date.now() < deadline) await Bun.sleep(20);
        expect(gateRequested).toBe(true);
        expect(await page.locator("iframe.notes-tab-editor").evaluate(element => element.hasAttribute("inert"))).toBe(true);
        releaseGate?.();
        await page.waitForSelector('iframe[src$="note=note-1"]:not([inert])');
        expect(await page.locator(".notes-tab[aria-selected=true]").textContent()).toContain("Crow note 01");
    } finally {
        releaseGate?.();
        try { await browser?.close(); } finally { server.stop(true); }
    }
}, 60_000);
