import { expect, test } from "bun:test";
import { chromium, type Locator, type Page } from "playwright-core";
import { notesPageFixture } from "./page-fixture";

const browserPath = process.env.NOTES_TEST_BROWSER;
const notes = Array.from({ length: 50 }, (_, index) => ({
    id: `note-${index}`,
    title: `Crow note ${String(index).padStart(2, "0")}`,
    updatedAt: 1,
}));
const text = Array.from({ length: 100 }, (_, index) => `Paragraph ${index} has a long passage about the crow and the harbor.`).join("\n\n");

async function checkMenu(page: Page, menu: Locator, trigger?: Locator): Promise<void> {
    await menu.waitFor({ state: "visible" });
    const bounds = await menu.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const space = Number.parseFloat(getComputedStyle(element).getPropertyValue("--vera-space"));
        const lines = Array.from(element.querySelectorAll("button"), button => {
            const range = document.createRange();
            range.selectNodeContents(button);
            return range.getClientRects().length;
        });
        return { left: rect.left, right: rect.right, menuWidth: rect.width, width: document.documentElement.clientWidth, margin: space * 2, lines };
    });
    expect(bounds.left).toBeGreaterThanOrEqual(bounds.margin - 1);
    expect(bounds.right).toBeLessThanOrEqual(bounds.width - bounds.margin + 1);
    if (bounds.width >= 720) expect(bounds.lines.every(count => count <= 1)).toBe(true);
    if (trigger) {
        const rect = await trigger.boundingBox();
        if (rect && rect.x + rect.width / 2 >= bounds.width / 2 && rect.x + rect.width - bounds.menuWidth >= bounds.margin && rect.x + rect.width <= bounds.width - bounds.margin) {
            expect(Math.abs(bounds.right - rect.x - rect.width)).toBeLessThanOrEqual(1);
        }
    }
    await page.keyboard.press("Escape");
}

(browserPath ? test : test.skip)("Notes layout, menus, keyboard navigation and switching in a browser", async () => {
    const result = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    const sourceResult = await Bun.build({ entrypoints: ["extensions/notes-source/browser/main.ts"], target: "browser" });
    if (!result.success || !result.outputs[0] || !sourceResult.success || !sourceResult.outputs[0]) throw new Error("Notes browser bundle failed");
    const bundle = await result.outputs[0].text();
    const source = await sourceResult.outputs[0].text();
    const css = await Bun.file("clients/annex/styles.css").text();
    const fixture = await notesPageFixture();
    const sourceFixture = await notesPageFixture(true);
    let releaseGate: (() => void) | undefined;
    let gateRequested = false;
    let delaySwitch = false;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const path = new URL(request.url).pathname.split("/").pop();
            if (path === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
            if (path === "source-bundle.js") return new Response(source, { headers: { "content-type": "text/javascript" } });
            if (path === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
            if (path === "" || path === "source") return new Response(path === "source" ? sourceFixture : fixture, { headers: { "content-type": "text/html" } });
            const body = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
            if (path === "read" && body.id === "note-1" && delaySwitch) {
                await new Promise<void>(resolve => {
                    releaseGate = resolve;
                    gateRequested = true;
                });
            }
            const data: Record<string, unknown> = {
                list: { notes, next_cursor: null },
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
        const rows = page.locator(".notes-row");
        await rows.first().click();
        await page.locator(".cm-line").first().waitFor();
        await page.locator(".notes-backlinks").getByText("Harbor backlink").waitFor({ state: "attached" });

        const search = page.getByRole("searchbox", { name: "Search notes" });
        await search.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        const themes = Array.from(new Bun.Glob("*.json").scanSync("clients/ui/src/theme/themes"));
        expect(themes.length).toBeGreaterThan(0);
        for (const name of themes) {
            const theme = await Bun.file(`clients/ui/src/theme/themes/${name}`).json() as { palette: Record<string, string>; colors: Record<string, string> };
            const focus = theme.palette[theme.colors.focus!];
            expect(focus).toBeDefined();
            await page.evaluate(color => document.documentElement.style.setProperty("--vera-focus", color!), focus);
            const searchFocus = await search.evaluate(input => {
                const field = input.closest<HTMLElement>(".notes-search-field")!;
                const probe = document.createElement("span");
                probe.style.color = "var(--vera-focus)";
                field.append(probe);
                const focusColor = getComputedStyle(probe).color;
                probe.remove();
                return {
                    focused: input === document.activeElement,
                    focusVisible: input.matches(":focus-visible"),
                    outline: getComputedStyle(input).outlineStyle,
                    fieldBorder: getComputedStyle(field).borderColor,
                    focusColor,
                };
            });
            expect(searchFocus.focused).toBe(true);
            expect(searchFocus.focusVisible).toBe(true);
            expect(searchFocus.outline).toBe("none");
            expect(searchFocus.fieldBorder).toBe(searchFocus.focusColor);
        }
        await page.evaluate(() => document.documentElement.style.removeProperty("--vera-focus"));

        for (const width of [360, 720, 1200]) {
            await page.setViewportSize({ width, height: 900 });
            const dimensions = await page.evaluate(() => ({
                height: document.documentElement.clientHeight,
                scrollHeight: document.documentElement.scrollHeight,
                width: document.documentElement.clientWidth,
                scrollWidth: document.documentElement.scrollWidth,
            }));
            expect(dimensions.scrollHeight).toBe(dimensions.height);
            expect(dimensions.scrollWidth).toBe(dimensions.width);
            const list = page.locator(".notes-list");
            const body = page.locator(".notes-note-body");
            const scrolls = await page.evaluate(() => {
                const list = document.querySelector<HTMLElement>(".notes-list")!;
                const body = document.querySelector<HTMLElement>(".notes-note-body")!;
                list.scrollTop = 0;
                body.scrollTop = 0;
                list.scrollTop = 100;
                const listTop = list.scrollTop;
                const bodyBefore = body.scrollTop;
                body.scrollTop = 100;
                return { listTop, bodyBefore, bodyTop: body.scrollTop, listAfter: list.scrollTop, documentTop: document.documentElement.scrollTop };
            });
            expect(scrolls.listTop).toBeGreaterThan(0);
            expect(scrolls.bodyBefore).toBe(0);
            expect(scrolls.bodyTop).toBeGreaterThan(0);
            expect(scrolls.listAfter).toBe(scrolls.listTop);
            expect(scrolls.documentTop).toBe(0);
            await list.evaluate(element => { element.scrollTop = 0; });
            await body.evaluate(element => { element.scrollTop = 0; });
            const more = page.getByRole("button", { name: "More", exact: true });
            await more.click();
            await checkMenu(page, page.getByRole("menu", { name: "More" }), more);
            const upload = page.getByRole("button", { name: "Upload", exact: true });
            await upload.click();
            await checkMenu(page, page.getByRole("menu", { name: "Upload" }), upload);
            const line = page.locator(".cm-line").first();
            const box = await line.boundingBox();
            if (!box) throw new Error("Missing paragraph layout");
            await page.mouse.click(Math.min(box.x + box.width - 2, width - 2), box.y + box.height / 2, { button: "right" });
            await checkMenu(page, page.locator(".notes-context-menu"));
            await page.getByRole("button", { name: "History", exact: true }).click();
            await page.locator(".notes-history-diff").waitFor();
            expect(await page.locator(".notes-backlinks").isVisible()).toBe(false);
            const rowLayout = await page.locator(".notes-history-row").first().evaluate(element => {
                const positions = Array.from(element.children, child => child.getBoundingClientRect().top);
                return { headingAligned: Math.abs(positions[0]! - positions[1]!) < 3, timeBelow: positions[2]! > positions[0]! };
            });
            expect(rowLayout).toEqual({ headingAligned: true, timeBelow: true });
            if (width === 360) {
                const diff = await page.locator(".notes-history-detail").boundingBox();
                expect(diff?.width ?? 0).toBeGreaterThanOrEqual(240);
            }
            await page.getByRole("button", { name: "Note", exact: true }).click();
        }

        await page.setViewportSize({ width: 1200, height: 900 });
        expect(await page.locator('.notes-row[tabindex="0"]').count()).toBe(1);
        await rows.first().focus();
        await page.keyboard.press("ArrowDown");
        expect(await rows.nth(1).evaluate(element => element === document.activeElement)).toBe(true);
        await page.keyboard.press("ArrowUp");
        expect(await rows.first().evaluate(element => element === document.activeElement)).toBe(true);
        await page.keyboard.press("End");
        expect(await rows.last().evaluate(element => element === document.activeElement)).toBe(true);
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>(".notes-title")?.value === "Crow note 49");
        expect(await page.locator('.notes-row[aria-current="true"] .notes-row-title').textContent()).toBe("Crow note 49");
        await page.locator('.notes-row[tabindex="0"]').focus();
        await page.keyboard.press("Home");
        expect(await rows.first().evaluate(element => element === document.activeElement)).toBe(true);
        await page.keyboard.press("Space");
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>(".notes-title")?.value === "Crow note 00");
        expect(await page.locator('.notes-row[aria-current="true"] .notes-row-title').textContent()).toBe("Crow note 00");
        await page.waitForFunction(() => !document.querySelector<HTMLInputElement>(".notes-title")?.disabled);

        delaySwitch = true;
        await rows.nth(1).click();
        const deadline = Date.now() + 5000;
        while (!gateRequested) {
            if (Date.now() > deadline) throw new Error("Timed out waiting for delayed note read");
            await Bun.sleep(20);
        }
        expect(await page.getByRole("button", { name: "New note" }).isDisabled()).toBe(true);
        expect(await page.getByRole("textbox", { name: "Note title" }).isDisabled()).toBe(true);
        releaseGate?.();
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>(".notes-title")?.value === "Crow note 01");
        await page.waitForFunction(() => !document.querySelector<HTMLInputElement>(".notes-title")?.disabled);
        expect(await page.getByRole("button", { name: "New note" }).isDisabled()).toBe(false);
        await page.setViewportSize({ width: 360, height: 480 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(await page.evaluate(() => document.documentElement.clientWidth));

        const sourcePage = await context.newPage();
        await sourcePage.goto(`http://127.0.0.1:${server.port}/source?note=note_00000000000000000000000000`);
        await sourcePage.locator(".notes-source-content .cm-line").first().waitFor();
        for (const width of [360, 720, 1200]) {
            await sourcePage.setViewportSize({ width, height: 900 });
            const dimensions = await sourcePage.evaluate(() => {
                const content = document.querySelector<HTMLElement>(".notes-source-content")!;
                const head = document.querySelector<HTMLElement>(".notes-source-head")!;
                const before = head.getBoundingClientRect().top;
                content.scrollTop = 100;
                return { height: document.documentElement.clientHeight, scrollHeight: document.documentElement.scrollHeight, top: content.scrollTop, before, after: head.getBoundingClientRect().top };
            });
            expect(dimensions.scrollHeight).toBe(dimensions.height);
            expect(dimensions.top).toBeGreaterThan(0);
            expect(dimensions.after).toBe(dimensions.before);
        }
        await sourcePage.setViewportSize({ width: 360, height: 480 });
        expect(await sourcePage.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(await sourcePage.evaluate(() => document.documentElement.clientHeight));
    } finally {
        releaseGate?.();
        try { await browser?.close(); } finally { server.stop(true); }
    }
}, 60_000);
