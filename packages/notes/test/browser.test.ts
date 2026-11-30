import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const browserPath = process.env.NOTES_TEST_BROWSER;

(browserPath ? test : test.skip)("@core notes editor uses real browser layout", async () => {
    const result = await Bun.build({
        entrypoints: [join(import.meta.dir, "browser-entry.ts")],
        target: "browser",
        format: "esm",
    });
    if (!result.success || !result.outputs[0]) throw new Error(`Browser bundle failed: ${result.logs.join("\n")}`);
    const bundle = await result.outputs[0].text();
    const profile = await mkdtemp(join(tmpdir(), "notes-browser-"));
    let server: ReturnType<typeof Bun.serve> | undefined;
    let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
    try {
        server = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch(request) {
                if (new URL(request.url).pathname === "/bundle.js") {
                    return new Response(bundle, { headers: { "content-type": "text/javascript" } });
                }
                return new Response('<!doctype html><html><body><div id="editor"></div><script type="module" src="/bundle.js"></script></body></html>', {
                    headers: { "content-type": "text/html" },
                });
            },
        });
        context = await chromium.launchPersistentContext(profile, {
            executablePath: browserPath,
            headless: true,
        });
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.waitForFunction(() => !!window.notesTest);

        const text = "start\n**bold** and [link](https://example.com)\nend";
        await page.evaluate(value => window.notesTest.mount(value), text);
        const editor = page.locator(".cm-content");
        await expect(page.locator(".cm-note-bold").count()).resolves.toBeGreaterThan(0);
        await expect(page.locator(".cm-note-link").count()).resolves.toBeGreaterThan(0);
        for (const word of ["bold", "link"]) {
            const start = text.indexOf(word);
            await page.evaluate(pos => window.notesTest.select(pos), start);
            await editor.focus();
            for (let offset = 1; offset <= word.length; offset++) {
                await page.keyboard.press("ArrowRight");
                expect(await page.evaluate(() => window.notesTest.selection())).toBe(start + offset);
            }
        }
        expect(await page.evaluate(() => window.notesTest.text())).toBe(text);

        await page.evaluate(() => window.notesTest.mount("top\n- [ ] task"));
        await page.evaluate(() => window.notesTest.remote([{ from: 0, to: 0, insert: "prefix " }]));
        await page.getByRole("button", { name: "Toggle task" }).click();
        expect(await page.evaluate(() => window.notesTest.text())).toBe("prefix top\n- [x] task");
        expect(await page.evaluate(() => window.notesTest.changes())).toEqual(["prefix top\n- [x] task"]);

        const widgetText = "top\n```demo\noriginal\n```\n![[target]]\nend";
        await page.evaluate(value => window.notesTest.mount(value), widgetText);
        expect(await page.locator(".test-widget").textContent()).toBe("Update widget");
        expect(await page.locator(".test-embed").textContent()).toBe("Embed: target");
        await page.locator(".test-widget").click();
        expect(await page.evaluate(() => window.notesTest.text())).toContain("```demo\nupdated\n```");
        expect(await page.locator(".test-widget").textContent()).toBe("Updated widget");
        await page.locator(".cm-note-block-widget").filter({ has: page.locator(".test-widget") })
            .locator(".cm-note-edit-source").click();
        expect(await page.locator(".test-widget").count()).toBe(0);
        expect(await page.locator(".cm-content").textContent()).toContain("```demo");
        await page.evaluate(() => window.notesTest.select(0));
        expect(await page.locator(".test-widget").count()).toBe(1);
        const embedPosition = (await page.evaluate(() => window.notesTest.text())).indexOf("![[target]]");
        await page.evaluate(pos => window.notesTest.select(pos + 3), embedPosition);
        expect(await page.locator(".test-embed").count()).toBe(0);
        expect(await page.locator(".cm-content").textContent()).toContain("![[target]]");

        const original = "😀 first\r\nsecond\r\n";
        await page.evaluate(value => window.notesTest.mount(value), original);
        expect(await page.evaluate(() => window.notesTest.text())).toBe(original);
        const start = original.indexOf("second");
        await page.evaluate(pos => window.notesTest.remote([{ from: pos, to: pos + 6, insert: "changed" }]), start);
        expect(await page.evaluate(() => window.notesTest.text())).toBe("😀 first\r\nchanged\r\n");
        expect(await page.evaluate(() => window.notesTest.changes())).toEqual([]);

        await page.evaluate(() => window.notesTest.mount("top\n- [ ] task", true));
        expect(await page.getByRole("button", { name: "Toggle task" }).isDisabled()).toBe(true);
        await editor.click();
        await page.keyboard.type("no change");
        expect(await page.evaluate(() => window.notesTest.text())).toBe("top\n- [ ] task");
        expect(await page.evaluate(() => window.notesTest.changes())).toEqual([]);

        const code = "# Crow\n\n```sql\nSELECT 'sail'\n```\n\n```rust\nfn sail() {}\n```\n";
        for (const [readOnly, source] of [[false, false], [false, true], [true, false]] as const) {
            await page.evaluate(([text, readOnly, showSource]) => window.notesTest.mount(text, readOnly, showSource), [code, readOnly, source] as const);
            await page.locator(".cm-notes-syntax-keyword").first().waitFor();
            expect(await page.locator(".cm-notes-syntax-keyword").allTextContents()).toContain("SELECT");
            expect(await page.locator(".cm-notes-syntax-keyword").allTextContents()).toContain("fn");
            expect(await page.locator(".cm-notes-syntax-string").allTextContents()).toContain("'sail'");
            expect(await page.evaluate(() => window.notesTest.text())).toBe(code);
        }
    } finally {
        try {
            await context?.close();
        } finally {
            server?.stop(true);
            await rm(profile, { recursive: true, force: true });
        }
    }
}, 30_000);
