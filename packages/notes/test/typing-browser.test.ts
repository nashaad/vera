import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type {} from "./browser-entry";

const browserPath = process.env.NOTES_TEST_BROWSER;

(browserPath ? test : test.skip)("@core typing inserts only typed characters in prose and code fences", async () => {
    const build = await Bun.build({ entrypoints: [join(import.meta.dir, "browser-entry.ts")], target: "browser" });
    if (!build.success || !build.outputs[0]) throw new Error("Browser bundle failed");
    const bundle = await build.outputs[0].text();
    const profile = await mkdtemp(join(tmpdir(), "notes-typing-browser-"));
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        if (new URL(request.url).pathname === "/bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
        return new Response('<!doctype html><div id="editor"></div><script type="module" src="/bundle.js"></script>', { headers: { "content-type": "text/html" } });
    } });
    let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
    try {
        context = await chromium.launchPersistentContext(profile, { executablePath: browserPath, headless: true });
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.waitForFunction(() => !!window.notesTest);
        for (const language of ["", "html", "jsx", "tsx", "js", "ts", "json", "css", "python", "shell", "yaml", "sql", "go", "rust", "diff"]) {
            const before = language ? `\`\`\`${language}\n\n\`\`\`` : "";
            const position = language ? language.length + 4 : 0;
            await page.evaluate(value => window.notesTest.mount(value), before);
            await page.evaluate(pos => window.notesTest.select(pos), position);
            await page.locator(".cm-content").focus();
            const typed = '<p>Hello <div><b>crow</b></div></p> ({["\'`';
            await page.keyboard.type(typed);
            const expected = before.slice(0, position) + typed + before.slice(position);
            expect({ language, text: await page.evaluate(() => window.notesTest.text()) }).toEqual({ language, text: expected });
            await page.keyboard.press("Enter");
            expect({ language, text: await page.evaluate(() => window.notesTest.text()) }).toEqual({ language, text: before.slice(0, position) + typed + "\n" + before.slice(position) });
            await page.evaluate(value => window.notesTest.mount(value), before);
            await page.evaluate(pos => window.notesTest.select(pos), position);
            await page.locator(".cm-content").focus();
            await page.keyboard.type("{");
            await page.keyboard.press("Enter");
            expect({ language, text: await page.evaluate(() => window.notesTest.text()) }).toEqual({ language, text: before.slice(0, position) + "{\n" + before.slice(position) });
        }
    } finally {
        await context?.close();
        server.stop(true);
        await rm(profile, { recursive: true, force: true });
    }
}, 30000);
