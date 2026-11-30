import { expect, test } from "bun:test";
import { chromium } from "playwright-core";

const browserPath = process.env.NOTES_TEST_BROWSER;

(browserPath ? test : test.skip)("@core Notes page resolves and resizes a file-backed wiki image", async () => {
    const result = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    if (!result.success || !result.outputs[0]) throw new Error(`Browser bundle failed: ${result.logs.join("\n")}`);
    const bundle = await result.outputs[0].text();
    const css = await Bun.file("clients/annex/styles.css").text();
    const text = "Opening line\n\n![map|300](./crow.svg)\n\n![[./crow.svg|300]]\n\nLast paragraph.";
    const imagePaths: string[] = [];
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const url = new URL(request.url);
            const path = url.pathname.split("/").pop();
            if (path === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
            if (path === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
            if (path === "") return new Response(`<!doctype html><link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module">import {mount} from '/bundle.js'; mount(document.querySelector('#root'),{api:'/api/',desktop:{setContextProvider(){},subscribeDraftAvailability(cb){cb(false);return ()=>{}},offerDraft(){},openPage(){},saveFile(){}}});</script>`, { headers: { "content-type": "text/html" } });
            if (path === "image") {
                imagePaths.push(url.searchParams.get("path") ?? "");
                return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"></svg>', { headers: { "content-type": "image/svg+xml" } });
            }
            const body = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
            if (path === "save") return Response.json({ rev: 2, merged: false, patch: null, conflicts: [], ids: {}, broken_links: [], broken_links_total: 0 });
            const data: Record<string, unknown> = {
                list: { notes: [{ id: "source", title: "Voyage notes", updatedAt: 1 }], next_cursor: null },
                read: { rev: 1, title: "Voyage notes", text },
                conflicts: { conflicts: [], next_before: null }, backlinks: { backlinks: [], next_cursor: null },
                "broken-links": { links: [], next_cursor: null }, head: { rev: 1, image_version: 0 },
                editors: { pages: [], nextOffset: null }, "editor-default": { editor: null },
            };
            return path && path in data ? Response.json(data[path]) : Response.json({ error: path, body }, { status: 404 });
        },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.getByRole("button", { name: "Voyage notes" }).click();
        const block = page.locator(".cm-note-block-widget").filter({ has: page.locator(".notes-image") });
        const image = block.locator("img");
        await image.waitFor({ state: "visible" });
        expect(await image.getAttribute("alt")).toBe("./crow.svg");
        const markdownImage = page.locator(".cm-line .notes-image img");
        await markdownImage.waitFor({ state: "visible" });
        expect(await markdownImage.getAttribute("alt")).toBe("map");
        expect(await markdownImage.getAttribute("src")).toBe(await image.getAttribute("src"));
        expect(imagePaths.length).toBeGreaterThanOrEqual(1);
        expect(imagePaths.every(path => path === "./crow.svg")).toBe(true);
        await image.hover();
        const handle = block.getByRole("button", { name: "Resize image" });
        const grip = await handle.boundingBox();
        if (!grip) throw new Error("Resize handle was not rendered");
        await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(grip.x + grip.width / 2 + 50, grip.y + grip.height / 2, { steps: 5 });
        expect(await image.evaluate(element => (element as HTMLElement).style.width)).toBe("350px");
        await page.mouse.up();
        await block.getByRole("button", { name: "Edit source" }).click();
        expect(await page.locator(".cm-content").textContent()).toContain("![[./crow.svg|350]]");
    } finally {
        try { await browser?.close(); } finally { server.stop(true); }
    }
}, 30_000);
