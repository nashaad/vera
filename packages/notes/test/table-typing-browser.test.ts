import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { NotesStore } from "../../../extensions/notes/store";
import type {} from "./table-typing-browser-entry";
import { runMarkedTableCase, runMarkedTableTypingAroundCase, runNoteViewTypingCases } from "../../../test/extensions/notes/note-view-typing-browser-cases";
import { runTableKeyBenchmark } from "./table-key-benchmark-helper";
import { runRandomTableTyping } from "./table-random-browser";

const browserPath = process.env.NOTES_TEST_BROWSER;
const surfaces = ["package", "buffer"] as const;

async function mount(page: Page, text: string, surface: typeof surfaces[number], position: number) {
    await page.evaluate(({ text, surface, position }) => {
        window.tableTyping.mount(text, surface);
        window.tableTyping.select(position);
    }, { text, surface, position });
}

async function text(page: Page) {
    return page.evaluate(() => window.tableTyping.text());
}

async function selection(page: Page) {
    return page.evaluate(() => window.tableTyping.selection());
}

async function largeGridCases(page: Page) {
    const largeTable = ["| Bird | Link |", "| --- | --- |", ...Array.from({ length: 199 }, (_, index) => `| Crow${index} | sail |`)].join("\n");
    const large = `Top\n\n${largeTable}\n\n${"filler line\n".repeat(65_000)}`;
    await mount(page, large, "package", 0);
    await page.locator(".cm-note-table-grid td").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type("a".repeat(60));
    expect(await text(page)).toBe(large.replace("Crow0", `Crow0${"a".repeat(60)}`));
    expect(await page.locator(".cm-note-table-grid input").inputValue({ timeout: 5000 })).toBe(`Crow0${"a".repeat(60)}`);

    await mount(page, large, "package", 0);
    await page.locator(".cm-note-table-grid td").first().click();
    const largeInput = page.locator(".cm-note-table-grid input");
    await largeInput.press("Meta+a");
    await largeInput.evaluate((input: HTMLInputElement) => {
        (window as unknown as { compositionEnds: number }).compositionEnds = 0;
        input.addEventListener("compositionend", () => { (window as unknown as { compositionEnds: number }).compositionEnds++; });
    });
    const largeCdp = await page.context().newCDPSession(page);
    await largeCdp.send("Input.imeSetComposition", { text: "é", selectionStart: 1, selectionEnd: 1 });
    await page.waitForTimeout(400);
    await page.evaluate(() => window.tableTyping.remote(0, 0, "Z"));
    expect(await page.evaluate(() => (window as unknown as { compositionEnds: number }).compositionEnds)).toBe(0);
    expect(await largeInput.inputValue()).toBe("é");
    await largeCdp.send("Input.insertText", { text: "é" });
    expect(await text(page)).toBe(`Z${large.replace("Crow0", "é")}`);
    await largeCdp.detach();
}

(browserPath ? test : test.skip)("table typing preserves paragraphs and cell spaces in Chromium", async () => {
    const result = await Bun.build({ entrypoints: [join(import.meta.dir, "table-typing-browser-entry.ts")], target: "browser" });
    if (!result.success || !result.outputs[0]) throw new Error(`Browser bundle failed: ${result.logs.join("\n")}`);
    const bundle = await result.outputs[0].text();
    let benchmarkBundles: { baseline: string; current: string } | undefined;
    const storeDirectory = mkdtempSync(join(tmpdir(), "vera-table-browser-"));
    const storePath = join(storeDirectory, "notes.db");
    let store = NotesStore.open(storePath);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/test/store/create") {
            const body = await request.json() as { text: string };
            const note = store.create({ title: "Crow's chart", text: body.text, author: "person", now: Date.now() });
            return Response.json({ id: note.id, rev: note.headRev });
        }
        if (path === "/test/store/save") {
            const body = await request.json() as { id: string; text: string; baseRev: number };
            return Response.json(store.save({ ...body, author: "person", now: Date.now() }));
        }
        if (path === "/test/store/read") {
            const body = await request.json() as { id: string };
            store.close();
            store = NotesStore.open(storePath);
            const note = store.read(body.id);
            return Response.json({ text: note?.text, rev: note?.headRev });
        }
        if (path === "/bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
        if (path === "/baseline.js" || path === "/current.js") {
            const script = path === "/baseline.js" ? benchmarkBundles?.baseline : benchmarkBundles?.current;
            return new Response(script, { headers: { "content-type": "text/javascript" } });
        }
        const script = path === "/baseline" ? "/baseline.js" : path === "/current" ? "/current.js" : "/bundle.js";
        return new Response(`<!doctype html><div class="notes-page"><div id="editor" class="notes-editor-content"></div></div><script type="module" src="${script}"></script>`, { headers: { "content-type": "text/html" } });
    } });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const page = await browser.newPage();
        if (process.env.NOTES_TABLE_KEY_BENCHMARK === "1") {
            const baselineRoot = process.env.NOTES_TABLE_BASE_ROOT;
            if (!baselineRoot) throw new Error("Set NOTES_TABLE_BASE_ROOT to a clean baseline worktree");
            await runTableKeyBenchmark({
                page,
                baselineRoot,
                serveBundles: async bundles => {
                    benchmarkBundles = bundles;
                    return { baseline: `http://127.0.0.1:${server.port}/baseline`, current: `http://127.0.0.1:${server.port}/current` };
                },
            });
            return;
        }
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.waitForFunction(() => !!window.tableTyping && !!window.noteViewTyping);
        if (process.env.NOTES_TABLE_MARK_ONLY === "1") {
            try {
                for (const ending of ["\n", "\r\n"]) {
                    await runMarkedTableTypingAroundCase(page, ending);
                    await runMarkedTableCase(page, ending);
                }
            } finally {
                await page.evaluate(() => window.noteViewTyping.destroy());
            }
            return;
        }
        if (process.env.NOTES_TABLE_RANDOM_ONLY === "1") {
            const pageStyles = await Bun.file(join(import.meta.dir, "../../../clients/annex/styles.css")).text();
            await page.addStyleTag({ content: `${pageStyles}\n.cm-content { font-family: Arial, sans-serif; font-size: 17px; --notes-line-padding-left: 13px; }` });
            await runRandomTableTyping(page);
            return;
        }
        if (process.env.NOTES_TABLE_LARGE_ONLY === "1") {
            await largeGridCases(page);
            return;
        }
        const pageStyles = await Bun.file(join(import.meta.dir, "../../../clients/annex/styles.css")).text();
        await page.addStyleTag({ content: `${pageStyles}\n.cm-content { font-family: Arial, sans-serif; font-size: 17px; --notes-line-padding-left: 13px; }` });
        await runNoteViewTypingCases(page);
        for (const surface of surfaces) {
            for (const ending of ["\n", "\r\n"]) {
                const lines = ["Top.", "", "| Bird | Link |", "| --- | --- |", "| Crow | one |", "| Jay | two |", "", "After words.", ""];
                const original = lines.join(ending);
                const normalized = lines.join("\n");
                const position = normalized.indexOf("\n\nAfter") + 1;
                for (const delay of [0, 30]) {
                    await mount(page, original, surface, position);
                    await page.keyboard.type("hello world", { delay });
                    const expected = original.replace(`${ending}${ending}After`, `${ending}${ending}hello world${ending}After`);
                    expect(await text(page)).toBe(expected);
                    expect(await selection(page)).toEqual({ anchor: position + 12, head: position + 12 });
                    await page.keyboard.press("Meta+z");
                    expect(await text(page)).toBe(original);
                    expect(await selection(page)).toEqual({ anchor: position, head: position });
                }
                for (const delay of [0, 30]) {
                    await mount(page, original, surface, 0);
                    const cell = page.locator(".cm-note-table-grid tr").nth(1).locator("td").first();
                    await cell.click();
                    const input = cell.locator(".cm-note-table-input");
                    await input.press("Meta+a");
                    await page.keyboard.type("big ", { delay });
                    await page.evaluate(() => window.tableTyping.save());
                    await page.keyboard.type("black  ", { delay });
                    await page.keyboard.press("Backspace");
                    await page.keyboard.type("bird", { delay });
                    expect(await input.inputValue()).toBe("big black bird");
                    expect(await text(page)).toBe(original.replace("Crow", "big black bird"));
                    expect(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([14, 14]);
                    await input.press("Meta+z");
                    expect(await text(page)).toBe(original);
                    expect(await input.inputValue()).toBe("Crow");
                    await input.press("Meta+Shift+z");
                    const editedCell = original.replace("Crow", "big black bird");
                    expect(await text(page)).toBe(editedCell);
                    expect(await input.inputValue()).toBe("big black bird");
                    await page.locator(".cm-note-table-grid th").first().click();
                    const header = page.locator(".cm-note-table-grid input");
                    expect(await header.inputValue()).toBe("Bird");
                    await header.press("End");
                    await page.keyboard.type("s", { delay });
                    expect(await text(page)).toBe(editedCell.replace("Bird", "Birds"));
                    expect(await header.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([5, 5]);
                    await header.press("Meta+z");
                    expect(await text(page)).toBe(editedCell);
                }

                await mount(page, original, surface, normalized.indexOf("| Crow"));
                expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
                await page.keyboard.type("X");
                expect(await page.locator(".cm-note-table-grid").count()).toBe(0);
                expect(await text(page)).toBe(original.replace("| Crow", "X| Crow"));
                expect(await page.evaluate(() => window.tableTyping.transitions())).toEqual([{ before: false, after: true, docChanged: true }]);
                await page.keyboard.press("Meta+z");
                expect(await text(page)).toBe(original);

                await mount(page, original, surface, 0);
                expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
                await page.locator(".cm-note-table-grid td").first().click();
                await page.getByRole("button", { name: "Edit source" }).click();
                await page.keyboard.press("Home");
                await page.keyboard.type("X");
                expect(await page.locator(".cm-note-table-grid").count()).toBe(0);
                expect(await text(page)).toBe(original.replace("| Crow", "X| Crow"));
                await page.keyboard.press("Meta+z");
                expect(await text(page)).toBe(original);
            }
        }
        for (const surface of surfaces) {
            const jumpLines = [...Array(80).fill("Crow charts the harbor."), "", "| Bird |", "| --- |", "| Crow |", "", ...Array(80).fill("A quiet sea.")];
            const jumpPosition = jumpLines.join("\n").indexOf("| Crow") + 2;
            for (const ending of ["\n", "\r\n"]) {
                const long = jumpLines.join(ending);
                for (const delay of [0, 30]) {
                    await mount(page, long, surface, 0);
                    await page.evaluate(position => {
                        document.querySelector<HTMLElement>(".cm-editor")!.style.height = "180px";
                        window.tableTyping.jump(position);
                    }, jumpPosition);
                    await page.waitForFunction(() => document.querySelector<HTMLElement>(".cm-scroller")!.scrollTop > 0 && !!document.querySelector(".cm-note-table-grid"));
                    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
                    const scrollBefore = await page.locator(".cm-scroller").evaluate((element: HTMLElement) => element.scrollTop);
                    await page.keyboard.type("X", { delay });
                    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
                    const scrollAfter = await page.locator(".cm-scroller").evaluate((element: HTMLElement) => element.scrollTop);
                    expect(await text(page)).toBe(long.replace("| Crow", "| XCrow"));
                    expect(await selection(page)).toEqual({ anchor: jumpPosition + 1, head: jumpPosition + 1 });
                    expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThan(20);
                    await page.keyboard.press("Meta+z");
                    expect(await text(page)).toBe(long);
                }
            }

            await mount(page, "", surface, 0);
            for (const [index, line] of ["| Bird |", "| --- |", "| Crow |"].entries()) {
                if (index > 0) await page.keyboard.press("Enter");
                await page.keyboard.type(line);
            }
            expect(await text(page)).toBe("| Bird |\n| --- |\n| Crow |");
            expect(await page.locator(".cm-note-table-grid").count()).toBe(0);

            for (const ending of ["\n", "\r\n"]) {
                for (const delay of [0, 30]) {
                    const prefix = ["Top", "", ""].join(ending);
                    const table = ["| Bird |", "| --- |", "| Crow |"].join(ending);
                    await mount(page, prefix, surface, prefix.replace(/\r\n/g, "\n").length);
                    for (const [index, line] of ["| Bird |", "| --- |", "| Crow |"].entries()) {
                        if (index > 0) await page.keyboard.press("Enter");
                        await page.keyboard.type(line, { delay });
                    }
                    expect(await text(page)).toBe(prefix + table);
                    const head = (prefix + table).replace(/\r\n/g, "\n").length;
                    expect(await selection(page)).toEqual({ anchor: head, head });
                    expect(await page.locator(".cm-note-table-grid").count()).toBe(0);
                    await page.keyboard.press("Enter");
                    expect(await page.locator(".cm-note-table-grid").count()).toBe(0);
                    await page.waitForTimeout(650);
                    await page.keyboard.type("| Jay |", { delay });
                    expect(await text(page)).toBe(`${prefix}${table}${ending}| Jay |`);
                    expect(await selection(page)).toEqual({ anchor: head + 8, head: head + 8 });
                    await page.keyboard.press("Meta+z");
                    expect(await text(page)).toBe(`${prefix}${table}${ending}`);
                    await page.keyboard.type("| Jay |", { delay });
                    await page.keyboard.press("Enter");
                    await page.keyboard.press("Enter");
                    expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
                }
            }
            for (const ending of ["\n", "\r\n"]) {
                const original = ["Top.", "", "| Bird | Link |", "| --- | --- |", "| Crow | one |"].join(ending);
                const normalizedLength = original.replace(/\r\n/g, "\n").length;
                await mount(page, original, surface, 0);
                expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
                await page.keyboard.press("Meta+a");
                expect(await selection(page)).toEqual({ anchor: 0, head: normalizedLength });
                await page.keyboard.type("x");
                expect(await text(page)).toBe("x");
                expect(await selection(page)).toEqual({ anchor: 1, head: 1 });
                await page.keyboard.press("Meta+z");
                expect(await text(page)).toBe(original);
                expect(await page.locator(".cm-note-table-grid").count()).toBe(1);

                for (const method of ["Meta+ArrowDown", "Control+End", "cell-enter", "cell-down", "click"]) {
                    for (const delay of [0, 30]) {
                        await mount(page, original, surface, 0);
                        expect(await text(page)).toBe(original);
                        if (method.startsWith("cell-")) {
                            await page.locator(".cm-note-table-grid td").first().click();
                            await page.keyboard.press(method === "cell-down" ? "ArrowDown" : "Enter");
                        } else if (method === "click") {
                            await page.locator(".cm-content").evaluate((element: HTMLElement) => { element.style.minHeight = "400px"; });
                            const box = await page.locator(".cm-note-table-grid").boundingBox();
                            if (!box) throw new Error("Missing table box");
                            await page.mouse.click(box.x + 10, box.y + box.height + 15);
                        } else {
                            await page.keyboard.press(method);
                        }
                        await page.keyboard.type("hello world", { delay });
                        expect(await text(page), JSON.stringify({ surface, ending, method, delay })).toBe(`${original}${ending}${ending}hello world`);
                        expect(await selection(page)).toEqual({ anchor: normalizedLength + 13, head: normalizedLength + 13 });
                        await page.keyboard.press("Meta+z");
                        expect(await text(page), `${surface}, ${JSON.stringify(ending)}, ${method}, ${delay}`).toBe(original);
                    }
                }
                const fenced = ["Top.", "", "| Bird |", "| --- |", "| Crow |", "", "```custom", "bird", "```"].join(ending);
                const fencePosition = fenced.replace(/\r\n/g, "\n").indexOf("\n\n```custom") + 13;
                for (const key of ["Enter", "ArrowDown"]) {
                    for (const delay of [0, 30]) {
                        await mount(page, fenced, surface, 0);
                        await page.locator(".cm-note-table-grid td").first().click();
                        await page.keyboard.press(key);
                        await page.keyboard.type("hello world", { delay });
                        expect(await text(page)).toBe(fenced.replace(`${ending}${ending}\`\`\`custom`, `${ending}${ending}hello world${ending}\`\`\`custom`));
                        expect(await selection(page)).toEqual({ anchor: fencePosition, head: fencePosition });
                        await page.keyboard.press("Meta+z");
                        expect(await text(page)).toBe(fenced);
                    }
                }
            }
        }
        for (const ending of ["\n", "\r\n"]) {
            const original = ["Top", "", "| Bird | Link |", "| --- | --- |", "| Crow | one |", "", "After"].join(ending);
            const position = original.replace(/\r\n/g, "\n").indexOf("\n\nAfter") + 1;
            for (const surface of surfaces) {
                for (const pasted of ["pasted words", "| Jay | two |"]) {
                    await mount(page, original, surface, position);
                    await page.evaluate(value => {
                        const clipboard = new DataTransfer();
                        clipboard.setData("text/plain", value);
                        document.querySelector(".cm-content")!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
                    }, pasted);
                    const separator = pasted.startsWith("|") ? "" : ending;
                    expect(await text(page)).toBe(original.replace(`${ending}${ending}After`, `${ending}${separator}${pasted}${ending}After`));
                    const head = position + pasted.length + (separator ? 1 : 0);
                    expect(await selection(page)).toEqual({ anchor: head, head });
                    await page.keyboard.press("Meta+z");
                    expect(await text(page)).toBe(original);
                }
                for (const delay of [0, 30]) {
                    await mount(page, original, surface, position);
                    await page.keyboard.type("| Jay | two |", { delay });
                    expect(await text(page)).toBe(original.replace(`${ending}${ending}After`, `${ending}| Jay | two |${ending}After`));
                    const head = position + "| Jay | two |".length;
                    expect(await selection(page)).toEqual({ anchor: head, head });
                    await page.keyboard.press("Meta+z");
                    expect(await text(page)).toBe(original);

                    const unpiped = ["Top", "", "Bird | Link", "--- | ---", "Crow | one", "", "After"].join(ending);
                    const blank = unpiped.replace(/\r\n/g, "\n").indexOf("\n\nAfter") + 1;
                    await mount(page, unpiped, surface, blank);
                    await page.keyboard.type("hello world", { delay });
                    expect(await text(page)).toBe(unpiped.replace(`${ending}${ending}After`, `${ending}hello world${ending}After`));
                    expect(await selection(page)).toEqual({ anchor: blank + 11, head: blank + 11 });
                    await page.keyboard.press("Meta+z");
                    expect(await text(page)).toBe(unpiped);
                }
            }

            await mount(page, original, "package", 0);
            const crow = original.indexOf("Crow");
            await page.evaluate(position => window.tableTyping.remote(position, position + 4, "Rook"), crow);
            expect(await page.locator(".cm-note-table-grid td").first().textContent()).toBe("Rook");
            await page.locator(".cm-note-table-grid td").first().click();
            await page.evaluate(position => window.tableTyping.remote(position, position + 4, "Fowl"), crow);
            expect(await page.locator(".cm-note-table-grid input").inputValue()).toBe("Fowl");
            expect(await text(page)).toBe(original.replace("Crow", "Fowl"));

            await mount(page, original, "package", 0);
            const cell = page.locator(".cm-note-table-grid td").first();
            await cell.click();
            const input = cell.locator("input");
            await input.press("Meta+a");
            await page.keyboard.type("big  ");
            await page.evaluate(() => window.tableTyping.remote(0, 0, "Deck "));
            expect(await input.inputValue()).toBe("big  ");
            expect(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([5, 5]);
            await page.keyboard.type("bird");
            expect(await text(page)).toBe(`Deck ${original.replace("Crow", "big  bird")}`);

            for (const surface of ["package", "buffer"] as const) {
                for (const delay of [0, 30]) {
                    await mount(page, original, surface, 0);
                    await page.locator(".cm-note-table-grid td").first().click();
                    const padded = page.locator(".cm-note-table-grid input");
                    await padded.press("Meta+a");
                    await page.keyboard.type("big ", { delay });
                    const leading = (await text(page)).indexOf("big");
                    await page.evaluate(pos => window.tableTyping.remote(pos, pos, "  "), leading);
                    const trailing = (await text(page)).indexOf(" | one |");
                    await page.evaluate(pos => window.tableTyping.remote(pos, pos, " "), trailing);
                    expect(await padded.inputValue()).toBe("big ");
                    expect(await padded.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([4, 4]);
                    await page.keyboard.type("bird", { delay });
                    expect(await text(page)).toBe(original.replace("| Crow | one |", "|   big bird  | one |"));
                    await padded.press("Meta+z");
                    expect(await text(page)).toBe(original.replace("| Crow | one |", "|   Crow  | one |"));
                    expect(await padded.inputValue()).toBe("Crow");
                }
            }

            await mount(page, original, "package", 0);
            await page.locator(".cm-note-table-grid td").first().click();
            const composing = page.locator(".cm-note-table-grid input");
            await composing.press("Meta+a");
            const cdp = await page.context().newCDPSession(page);
            await cdp.send("Input.imeSetComposition", { text: "é", selectionStart: 1, selectionEnd: 1 });
            expect(await composing.inputValue()).toBe("é");
            await page.evaluate(() => window.tableTyping.remote(0, 0, "Deck "));
            await cdp.send("Input.insertText", { text: "é" });
            expect(await composing.inputValue()).toBe("é");
            expect(await composing.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([1, 1]);
            expect(await text(page)).toBe(`Deck ${original.replace("Crow", "é")}`);
            await page.keyboard.press("Meta+z");
            expect(await text(page)).toBe(`Deck ${original}`);
            expect(await composing.inputValue()).toBe("Crow");
            await cdp.detach();
        }
        await largeGridCases(page);

        for (const surface of ["package", "buffer"] as const) {
            for (const ending of ["\n", "\r\n"]) {
                for (const delay of [0, 30]) {
                    for (const syntax of ["![[Bird]]", "![Bird](bird.png)", "> [!note] Title", "```custom\nbird\n```"]) {
                        const prefix = ["Top", "", ""].join(ending);
                        const beforeTyping = prefix + syntax.replace(/\n/g, ending);
                        await mount(page, prefix, surface, prefix.replace(/\r\n/g, "\n").length);
                        for (const [index, line] of syntax.split("\n").entries()) {
                            if (index > 0) await page.keyboard.press("Enter");
                            await page.keyboard.type(line, { delay });
                        }
                        expect(await text(page)).toBe(beforeTyping);
                        await page.waitForTimeout(550);
                        await page.keyboard.type(" hello world", { delay });
                        expect(await text(page)).toBe(`${beforeTyping} hello world`);
                        const head = beforeTyping.replace(/\r\n/g, "\n").length + 12;
                        expect(await selection(page)).toEqual({ anchor: head, head });
                        await page.keyboard.press("Meta+z");
                        expect(await text(page)).toBe(beforeTyping);
                    }
                }
            }
        }

        const visual = "Top\n\n| Label | Number |\n| --- | ---: |\n| `bird` | 1 |\n\n![[bird.png]]\n\nBottom";
        await mount(page, visual, "package", 0);
        const appearance = await page.evaluate(() => {
            const line = document.querySelector<HTMLElement>(".cm-line:not(.cm-note-block-widget)")!;
            const cell = document.querySelector<HTMLElement>(".cm-note-table-grid td")!;
            const header = document.querySelector<HTMLElement>(".cm-note-table-grid th")!;
            const right = document.querySelector<HTMLElement>(".cm-note-table-grid td:last-child")!;
            const code = cell.querySelector<HTMLElement>(".cm-note-inline-code")!;
            const image = document.querySelector<HTMLElement>(".cm-note-block-widget img")!;
            const textStyle = getComputedStyle(line);
            const cellStyle = getComputedStyle(cell);
            return {
                textFont: textStyle.fontFamily,
                cellFont: cellStyle.fontFamily,
                textSize: textStyle.fontSize,
                cellSize: cellStyle.fontSize,
                cellBackground: cellStyle.backgroundColor,
                headerBackground: getComputedStyle(header).backgroundColor,
                headerAlign: getComputedStyle(header).textAlign,
                cellAlign: cellStyle.textAlign,
                rightAlign: getComputedStyle(right).textAlign,
                codeBackground: getComputedStyle(code).backgroundColor,
                textLeft: line.getBoundingClientRect().left + parseFloat(textStyle.paddingLeft),
                imageLeft: image.getBoundingClientRect().left,
            };
        });
        expect(appearance.cellFont).toBe(appearance.textFont);
        expect(appearance.cellSize).toBe(appearance.textSize);
        expect(appearance.cellBackground).toBe("rgba(0, 0, 0, 0)");
        expect(appearance.headerBackground).not.toBe(appearance.cellBackground);
        expect(appearance.headerAlign).toBe("left");
        expect(appearance.cellAlign).toBe("left");
        expect(appearance.rightAlign).toBe("right");
        expect(appearance.codeBackground).not.toBe("rgba(0, 0, 0, 0)");
        expect(Math.abs(appearance.imageLeft - appearance.textLeft)).toBeLessThan(1);

        await runRandomTableTyping(page);
    } finally {
        try { await browser?.close(); } finally {
            server.stop(true);
            store.close();
            rmSync(storeDirectory, { recursive: true, force: true });
        }
    }
}, process.env.NOTES_TABLE_KEY_BENCHMARK === "1" ? 600_000 : 240_000);
