import { expect, test } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright-core";

const browserPath = process.env.NOTES_TEST_BROWSER;

(browserPath ? test : test.skip)("@core mixed preview renders tables, code, callouts, tasks, links and images", async () => {
    const result = await Bun.build({ entrypoints: [join(import.meta.dir, "browser-entry.ts")], target: "browser", format: "esm" });
    if (!result.success || !result.outputs[0]) throw new Error(`Browser bundle failed: ${result.logs.join("\n")}`);
    const bundle = await result.outputs[0].text();
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
            if (new URL(request.url).pathname === "/bundle.js") {
                return new Response(bundle, { headers: { "content-type": "text/javascript" } });
            }
            return new Response('<!doctype html><div id="editor"></div><script type="module" src="/bundle.js"></script>', {
                headers: { "content-type": "text/html" },
            });
        },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.waitForFunction(() => !!window.notesTest);
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"></svg>').toString("base64");
        const text = `intro\n\n| Crew | Link |\n| --- | --- |\n| crow | [[Reef\\|harbor]] |\n\n\`\`\`sql\nSELECT 'sail'\n\`\`\`\n\n> [!warning] Reef\n> Watch\n\n- [ ] task\n\n[[Crow|captain]]\n\n![map|300x200](data:image/svg+xml;base64,${svg})\n`;
        for (const readOnly of [false, true]) {
            await page.evaluate(([content, locked]) => window.notesTest.mount(content, locked), [text, readOnly] as const);
            await page.locator(".cm-notes-syntax-keyword").first().waitFor();
            await page.locator(".cm-note-image").waitFor();
            expect(await page.locator(".cm-note-table-grid table").count()).toBe(1);
            expect(await page.locator(".cm-note-table-grid td .cm-note-link").textContent()).toBe("[[Reef\\|harbor]]");
            expect(await page.locator(".cm-notes-syntax-keyword").allTextContents()).toContain("SELECT");
            expect(await page.locator(".cm-notes-syntax-string").allTextContents()).toContain("'sail'");
            expect(await page.locator(".cm-note-callout-warning").count()).toBeGreaterThan(0);
            expect(await page.getByRole("checkbox", { name: "Toggle task" }).isDisabled()).toBe(readOnly);
            expect(await page.locator(".cm-note-wiki").textContent()).toBe("captain");
            expect(await page.locator(".cm-note-image").evaluate(element => ({
                width: (element as HTMLElement).style.width,
                height: (element as HTMLElement).style.height,
            }))).toEqual({ width: "300px", height: "200px" });
            expect(await page.getByRole("button", { name: "Resize image" }).count()).toBe(readOnly ? 0 : 1);
            expect(await page.evaluate(() => window.notesTest.text())).toBe(text);
        }
    } finally {
        try { await browser?.close(); } finally { server.stop(true); }
    }
}, 30_000);
