import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { notesPageFixture } from "./page-fixture";

const browserPath = process.env.NOTES_TEST_BROWSER;

(browserPath ? test : test.skip)("History preserves scroll and focus across selection and paging", async () => {
    const result = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    if (!result.success || !result.outputs[0]) throw new Error("Notes browser bundle failed");
    const bundle = await result.outputs[0].text();
    const css = await Bun.file("clients/annex/styles.css").text();
    const fixture = await notesPageFixture();
    let failPage = false;
    let failLatest = false;
    const server = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        async fetch(request) {
            const path = new URL(request.url).pathname.split("/").pop();
            if (path === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
            if (path === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
            if (!path) return new Response(fixture, { headers: { "content-type": "text/html" } });
            const body = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
            if (path === "history" && ((body.before && failPage) || (!body.before && failLatest))) return Response.json({ error: "Page failed" }, { status: 500 });
            const top = typeof body.before === "number" ? body.before - 1 : 260;
            const revisions = Array.from({ length: Math.min(top, 50) }, (_, i) => ({ rev: top - i, author: "Crow", kind: "save", createdAt: 1 }));
            const prefix = Array.from({ length: 100 }, (_, i) => `unchanged line ${i}\n`).join("");
            const data: Record<string, unknown> = {
                list: { notes: [{ id: "note-1", title: "Crow note", updatedAt: 1 }], next_cursor: null },
                read: { rev: 260, title: "Crow note", text: "Crow" },
                conflicts: { conflicts: [], next_before: null }, backlinks: { backlinks: [], next_cursor: null },
                "broken-links": { links: [], next_cursor: null }, head: { rev: 260, title: "Crow note", image_version: 0, conflict_version: "0" },
                editors: { pages: [], nextOffset: null }, "editor-default": { editor: null },
                history: { revisions, next_before: top > 50 ? top - 49 : null },
                revision: { text: `${prefix}${Number(body.rev) % 2 ? "old" : "new"} harbor\n` },
            };
            return path && path in data ? Response.json(data[path]) : Response.json({ error: path }, { status: 404 });
        },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
        page.setDefaultTimeout(5000);
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.locator(".notes-row").first().click();
        await page.locator(".notes-tabs button").getByText("History", { exact: true }).click();
        const rows = page.locator(".notes-history-row");
        const sidebar = page.locator(".notes-history-sidebar");
        await rows.nth(35).scrollIntoViewIfNeeded();
        const before = await sidebar.evaluate(el => el.scrollTop);
        await rows.nth(35).click();
        await page.locator(".notes-history-diff ins").waitFor();
        expect(await sidebar.evaluate(el => el.scrollTop)).toBe(before);
        expect(await rows.nth(35).evaluate(el => el === document.activeElement)).toBe(true);
        await rows.nth(36).focus();
        const keyboardScroll = await sidebar.evaluate(el => el.scrollTop);
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.querySelector(".notes-history-detail h3")?.textContent === "rev 223 to rev 224");
        expect(await sidebar.evaluate(el => el.scrollTop)).toBe(keyboardScroll);
        expect(await rows.nth(36).evaluate(el => el === document.activeElement)).toBe(true);
        const geometry = await page.evaluate(() => {
            const detail = document.querySelector<HTMLElement>(".notes-history-detail")!;
            const change = detail.querySelector("ins, del")!.getBoundingClientRect();
            const box = detail.getBoundingClientRect();
            return { top: detail.scrollTop, visible: change.top >= box.top - 1 && change.top < box.bottom, page: document.documentElement.scrollTop };
        });
        expect(geometry.top).toBeGreaterThan(0);
        expect(geometry.visible).toBe(true);
        expect(geometry.page).toBe(0);
        for (const name of ["dark", "light"]) {
            const theme = await Bun.file(`clients/ui/src/theme/themes/${name}.json`).json() as { palette: Record<string, string>; colors: Record<string, string> };
            const colors = Object.fromEntries(Object.entries(theme.colors).map(([key, value]) => [`--vera-${key}`, theme.palette[value]]));
            await page.evaluate(values => { for (const [key, value] of Object.entries(values)) if (value) document.documentElement.style.setProperty(key, value); }, colors);
            const color = await page.locator(".notes-history-diff").evaluate(el => ({ text: getComputedStyle(el).color, ins: getComputedStyle(el.querySelector("ins")!).color, del: getComputedStyle(el.querySelector("del")!).color }));
            expect(color.ins).not.toBe(color.text);
            expect(color.del).not.toBe(color.text);
            expect(color.ins).not.toBe(color.del);
        }
        const more = page.getByRole("button", { name: "Load more" });
        await more.evaluate(button => {
            button.setAttribute("aria-disabled", "true");
            const comparison = button.cloneNode(true) as HTMLButtonElement;
            comparison.removeAttribute("aria-disabled");
            comparison.disabled = true;
            comparison.id = "disabled-comparison";
            comparison.textContent = "Disabled comparison";
            button.parentElement!.append(comparison);
        });
        await more.focus();
        await more.hover();
        const disabledStyles = await page.evaluate(() => {
            const button = document.querySelector<HTMLElement>('.notes-history-paging [aria-disabled="true"]')!;
            const comparison = document.querySelector<HTMLElement>("#disabled-comparison")!;
            const properties = (element: HTMLElement) => {
                const style = getComputedStyle(element);
                return { opacity: style.opacity, cursor: style.cursor, background: style.backgroundColor };
            };
            return { focused: document.activeElement === button, actual: properties(button), expected: properties(comparison) };
        });
        expect(disabledStyles.focused).toBe(true);
        expect(disabledStyles.actual).toEqual(disabledStyles.expected);
        await more.evaluate(button => { button.setAttribute("aria-disabled", "false"); document.querySelector("#disabled-comparison")!.remove(); });
        failPage = true;
        await more.click();
        await page.waitForTimeout(100);
        expect(await more.evaluate(el => el === document.activeElement)).toBe(true);
        failPage = false;
        await more.click();
        await rows.nth(75).waitFor();
        expect(await more.evaluate(el => el === document.activeElement)).toBe(true);
        await rows.nth(75).scrollIntoViewIfNeeded();
        const olderScroll = await sidebar.evaluate(el => el.scrollTop);
        await rows.nth(75).click();
        expect(await sidebar.evaluate(el => el.scrollTop)).toBe(olderScroll);
        expect(await rows.nth(75).evaluate(el => el === document.activeElement)).toBe(true);
        await page.waitForTimeout(1200);
        expect(await rows.nth(75).evaluate(el => el === document.activeElement)).toBe(true);
        for (let count = 0; count < 4; count++) {
            await more.click();
            await page.waitForFunction(index => {
                const rows = document.querySelectorAll(".notes-history-row");
                return rows[rows.length - 1]?.getAttribute("aria-label")?.startsWith(`rev ${index},`);
            }, [111, 61, 11, 1][count]);
        }
        const latest = page.getByRole("button", { name: "Back to latest" });
        expect(await latest.evaluate(el => el === document.activeElement)).toBe(true);
        await page.waitForTimeout(1200);
        expect(await latest.evaluate(el => el === document.activeElement)).toBe(true);
        failLatest = true;
        await latest.click();
        await page.waitForTimeout(100);
        expect(await latest.evaluate(el => el === document.activeElement)).toBe(true);
        expect(await rows.count()).toBe(160);
        failLatest = false;
        await latest.click();
        await rows.nth(49).waitFor();
        await page.waitForFunction(() => document.querySelector(".notes-history-row")?.textContent?.includes("rev 260"));
        expect(await more.evaluate(el => el === document.activeElement)).toBe(true);
    } finally {
        try { await browser?.close(); } finally { server.stop(true); }
    }
}, 60_000);
