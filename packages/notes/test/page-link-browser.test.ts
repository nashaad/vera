import { expect, test } from "bun:test";
import { chromium } from "playwright-core";

interface ClipboardTestGlobal {
    copiedText: string;
}

const browserPath = process.env.NOTES_TEST_BROWSER;
const text = "Opening line\n\nFirst [[Harbor]] and [[Shoal#^water]] side by side.\n\nMissing [[Unknown]] here.\n\nLast paragraph.\n\n| Ship | Link |\n| --- | --- |\n| Crow | [[Harbor]] |";

(browserPath ? test : test.skip)("@core Notes page maps decorated links and paragraph menu coordinates", async () => {
    const result = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    if (!result.success || !result.outputs[0]) throw new Error(`Browser bundle failed: ${result.logs.join("\n")}`);
    const bundle = await result.outputs[0].text();
    const css = await Bun.file("clients/annex/styles.css").text();
    const resolutions: string[] = [];
    const paragraphs: unknown[] = [];
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const path = new URL(request.url).pathname.split("/").pop();
            if (path === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
            if (path === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
            if (path === "") return new Response(`<!doctype html><link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module">import {mount} from '/bundle.js'; mount(document.querySelector('#root'),{api:'/api/',desktop:{setContextProvider(){},subscribeDraftAvailability(cb){cb(false);return ()=>{}},offerDraft(){},openPage(){},saveFile(){}}});</script>`, { headers: { "content-type": "text/html" } });
            const body = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
            if (path === "resolve-link") {
                resolutions.push(String(body.target));
                if (body.target === "Unknown") return Response.json({ status: "missing" });
                return Response.json({ status: "resolved", id: "target", title: "Destination", rev: 1, block_id: body.target === "Shoal#^water" ? "water" : null, paragraph: body.target === "Shoal#^water" ? 2 : null, text: "Destination text" });
            }
            if (path === "block-id") {
                paragraphs.push(body);
                return Response.json({ block_id: "copy123", rev: 1, patch: null });
            }
            const data: Record<string, unknown> = {
                list: { notes: [{ id: "source", title: "Voyage notes", updatedAt: 1 }], next_cursor: null },
                read: body.id === "target" ? { rev: 1, title: "Destination", text: "Destination text" } : { rev: 1, title: "Voyage notes", text },
                conflicts: { conflicts: [], next_before: null }, backlinks: { backlinks: [], next_cursor: null },
                "broken-links": { links: [], next_cursor: null }, head: { rev: 1, image_version: 0 },
                editors: { pages: [], nextOffset: null }, "editor-default": { editor: null },
            };
            return path && path in data ? Response.json(data[path]) : Response.json({ error: path }, { status: 404 });
        },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        await context.addInitScript(() => {
            Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value: string) => { (globalThis as unknown as ClipboardTestGlobal).copiedText = value; } } });
        });
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${server.port}/`);
        const openSource = async () => {
            await page.getByRole("button", { name: "Voyage notes" }).click();
            await page.locator(".cm-note-wiki").first().waitFor();
        };
        const waitFor = async (condition: () => boolean) => {
            const deadline = Date.now() + 5000;
            while (!condition()) {
                if (Date.now() > deadline) throw new Error("Timed out waiting for request");
                await Bun.sleep(20);
            }
        };
        await openSource();
        const modifier = await page.evaluate(() => /^Mac/i.test(navigator.platform) ? "Meta" : "Control");
        for (const [label, target] of [["Harbor", "Harbor"], ["Shoal", "Shoal#^water"], ["Unknown", "Unknown"]] as const) {
            const link = page.locator(".cm-note-wiki").filter({ hasText: label });
            expect(await link.textContent()).toBe(label);
            const box = await link.boundingBox();
            if (!box) throw new Error(`No layout for ${label}`);
            await page.keyboard.down(modifier);
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            await page.keyboard.up(modifier);
            await waitFor(() => resolutions.at(-1) === target).catch(() => { throw new Error(`Expected ${target}, received ${JSON.stringify(resolutions)}`); });
            if (target === "Unknown") {
                await page.getByText("Missing link target.").waitFor();
            } else {
                await page.getByText("Destination text").first().waitFor();
                await openSource();
            }
        }
        const tableLink = page.locator(".cm-note-table-grid td .cm-note-link");
        expect(await tableLink.textContent()).toBe("[[Harbor]]");
        const tableBox = await tableLink.boundingBox();
        if (!tableBox) throw new Error("No layout for table link");
        await page.keyboard.down(modifier);
        await page.mouse.click(tableBox.x + tableBox.width / 2, tableBox.y + tableBox.height / 2);
        await page.keyboard.up(modifier);
        await waitFor(() => resolutions.length === 4);
        expect(resolutions).toEqual(["Harbor", "Shoal#^water", "Unknown", "Harbor"]);
        await page.getByText("Destination text").first().waitFor();
        await openSource();
        const paragraph = page.locator(".cm-line").filter({ hasText: "Missing " });
        const box = await paragraph.boundingBox();
        if (!box) throw new Error("No layout for missing-link paragraph");
        await page.mouse.click(box.x + 25, box.y + box.height / 2, { button: "right" });
        await page.getByRole("menuitem", { name: "Copy link to paragraph" }).click();
        await waitFor(() => paragraphs.length === 1);
        expect(paragraphs[0]).toEqual({ id: "source", base_rev: 1, paragraph: 4 });
        await page.waitForFunction(() => (globalThis as unknown as ClipboardTestGlobal).copiedText === "[[Voyage notes#^copy123]]");
    } finally {
        try { await browser?.close(); } finally { server.stop(true); }
    }
}, 30_000);
