import { expect, test } from "bun:test";
import { chromium } from "playwright-core";

const browserPath = process.env.NOTES_TEST_BROWSER;

(browserPath ? test : test.skip)("@core a refused conflict draft supports mouse and keyboard selection and copy", async () => {
    const result = await Bun.build({ entrypoints: ["packages/notes/test/conflict-copy-entry.ts"], target: "browser" });
    if (!result.success || !result.outputs[0]) throw new Error("Conflict browser bundle failed");
    const bundle = await result.outputs[0].text();
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
            return new URL(request.url).pathname === "/bundle.js"
                ? new Response(bundle, { headers: { "content-type": "text/javascript" } })
                : new Response('<!doctype html><meta charset="utf-8"><style>.notes-conflict-text{white-space:pre-wrap}</style><script type="module" src="/bundle.js"></script>', { headers: { "content-type": "text/html" } });
        },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const page = await browser.newPage();
        page.setDefaultTimeout(5000);
        page.on("pageerror", error => console.error("Browser error:", error));
        await page.goto(`http://127.0.0.1:${server.port}/`);
        const draft = page.getByRole("textbox", { name: "Conflict draft" });
        await draft.waitFor();
        for (const name of ["Use mine", "Use suggested", "Edit"]) {
            expect(await page.getByRole("button", { name, exact: true }).isDisabled()).toBe(true);
        }
        expect(await page.getByRole("button", { name: "Keep theirs", exact: true }).isEnabled()).toBe(true);
        const bounds = await draft.evaluate(element => {
            const range = document.createRange();
            range.selectNodeContents(element);
            const rect = range.getBoundingClientRect();
            return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
        });
        await page.mouse.move(bounds.left + 1, bounds.y);
        await page.mouse.down();
        await page.mouse.move(bounds.right - 1, bounds.y, { steps: 8 });
        await page.mouse.up();
        expect((await page.evaluate(() => window.getSelection()?.toString() ?? "")).length).toBeGreaterThan(0);
        await draft.focus();
        await page.keyboard.press("Home");
        await page.keyboard.press("Shift+End");
        expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("blue crow");
        const prevented = await draft.evaluate(element => {
            const clipboard = new DataTransfer();
            const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: clipboard });
            element.dispatchEvent(event);
            return event.defaultPrevented;
        });
        expect(prevented).toBe(true);
        expect(await page.locator("body").getAttribute("data-copied")).toBe("blue crow");
        await page.keyboard.type("x");
        expect(await draft.textContent()).toBe("blue crow");
    } finally {
        try { await browser?.close(); } finally { server.stop(true); }
    }
}, 30_000);
