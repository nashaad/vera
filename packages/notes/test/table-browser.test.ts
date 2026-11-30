import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import type {} from "./table-browser-entry";

const browserPath = process.env.NOTES_TEST_BROWSER;
const table = "before\n| Name | Value |\n| --- | --- |\n| crow | gold |\n| ship | sea |\n\nafter";

async function cell(page: Page, row: number, column: number) {
    const target = page.locator(".cm-note-table-grid tr").nth(row).locator("th, td").nth(column);
    await target.click();
    const input = target.locator(".cm-note-table-input");
    await input.waitFor();
    return input;
}

(browserPath ? test : test.skip)("@core notes table grid works in Chromium", async () => {
    const result = await Bun.build({ entrypoints: [join(import.meta.dir, "table-browser-entry.ts")], target: "browser" });
    if (!result.success || !result.outputs[0]) throw new Error(`Browser bundle failed: ${result.logs.join("\n")}`);
    const bundle = await result.outputs[0].text();
    const profile = await mkdtemp(join(tmpdir(), "notes-table-browser-"));
    let server: ReturnType<typeof Bun.serve> | undefined;
    let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
    try {
        server = Bun.serve({
            hostname: "127.0.0.1", port: 0,
            fetch(request) {
                if (new URL(request.url).pathname === "/bundle.js") {
                    return new Response(bundle, { headers: { "content-type": "text/javascript" } });
                }
                return new Response('<!doctype html><html><body><div id="editor"></div><script type="module" src="/bundle.js"></script></body></html>', {
                    headers: { "content-type": "text/html" },
                });
            },
        });
        context = await chromium.launchPersistentContext(profile, { executablePath: browserPath, headless: true });
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.waitForFunction(() => !!window.tableTest);
        await page.evaluate(text => window.tableTest.mount(text), table);
        expect(await page.locator(".cm-note-table-grid table").count()).toBe(1);
        expect(await page.locator(".cm-note-table-grid th").count()).toBe(2);
        expect(await page.locator(".cm-note-table-grid td").count()).toBe(4);

        let input = await cell(page, 1, 0);
        await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(2, 2));
        await page.evaluate(() => window.tableTest.remote([{ from: 0, to: 0, insert: "new " }]));
        expect(await input.evaluate(element => document.activeElement === element)).toBe(true);
        expect(await input.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(2);
        const other = (await page.evaluate(() => window.tableTest.text())).indexOf("gold");
        await page.evaluate(position => window.tableTest.remote([{ from: position, to: position + 4, insert: "coin" }]), other);
        expect(await input.evaluate(element => document.activeElement === element)).toBe(true);
        expect(await input.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(2);
        await page.keyboard.type("X");
        expect(await page.evaluate(() => window.tableTest.text())).toContain("crXow | coin");
        await page.keyboard.press("Meta+z");
        expect(await page.evaluate(() => window.tableTest.text())).toContain("crow | coin");
        expect(await page.locator(".cm-note-table-input:focus").count()).toBe(1);
        await page.keyboard.press("Meta+Shift+z");
        expect(await page.evaluate(() => window.tableTest.text())).toContain("crXow | coin");

        await page.evaluate(text => window.tableTest.mount(text), table);
        input = await cell(page, 1, 0);
        await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(element.value.length, element.value.length));
        await page.keyboard.press("ArrowRight");
        expect(await page.locator(".cm-note-table-grid tr").nth(1).locator("th, td").nth(1).locator(".cm-note-table-input:focus").count()).toBe(1);
        await page.keyboard.press("ArrowDown");
        expect(await page.locator(".cm-note-table-grid tr").nth(2).locator("th, td").nth(1).locator(".cm-note-table-input:focus").count()).toBe(1);
        await page.keyboard.press("Escape");
        expect(await page.locator(".cm-content:focus").count()).toBe(1);

        await page.evaluate(text => window.tableTest.mount(text), table);
        input = await cell(page, 1, 0);
        await input.evaluate(element => {
            const data = new DataTransfer();
            data.setData("text/plain", "one\ttwo\nthree\tfour");
            element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
        });
        const pasted = await page.evaluate(() => window.tableTest.text());
        expect(pasted).toContain("one");
        expect(pasted).toContain("two");
        expect(pasted).toContain("three");
        expect(pasted).toContain("four");
        await page.keyboard.press("Meta+z");
        expect(await page.evaluate(() => window.tableTest.text())).toBe(table);

        await page.evaluate(text => window.tableTest.mount(text), table);
        input = await cell(page, 1, 0);
        await input.fill("");
        for (const character of "[[Crow\\|Map]]") {
            await page.keyboard.type(character);
            expect(await page.evaluate(() => window.tableTest.text())).toContain("gold");
            expect(await page.locator(".cm-note-table-grid tr").nth(1).locator("th, td").count()).toBe(2);
        }
        expect(await input.inputValue()).toBe("[[Crow\\|Map]]");
        expect(await page.evaluate(() => window.tableTest.text())).toContain("[[Crow\\\\\\|Map]] | gold |");
        expect(await page.locator(".cm-note-table-grid tr").nth(1).locator("th, td").count()).toBe(2);
        await page.keyboard.press("Escape");
        input = await cell(page, 1, 0);
        expect(await input.inputValue()).toBe("[[Crow\\|Map]]");
        await input.fill("");
        await page.keyboard.type("[[Crow|label]]");
        expect(await page.evaluate(() => window.tableTest.text())).toContain("[[Crow\\|label]]");
        expect(await page.evaluate(() => window.tableTest.text())).toContain("gold");
        expect(await page.locator(".cm-note-table-grid tr").nth(1).locator("th, td").count()).toBe(2);

        await page.evaluate(text => window.tableTest.mount(text), table);
        await cell(page, 1, 0);
        for (const label of ["Add row", "Add column", "Delete row", "Delete column", "Align left", "Align center", "Align right", "Edit source"]) {
            expect(await page.getByRole("button", { name: label, exact: true }).count()).toBe(1);
        }
        await page.getByRole("button", { name: "Edit source", exact: true }).click();
        expect(await page.locator(".cm-note-table-grid").count()).toBe(0);
        await page.evaluate(() => window.tableTest.select(0));
        expect(await page.locator(".cm-note-table-grid").count()).toBe(1);

        await page.evaluate(text => window.tableTest.mount(text, { source: true }), table);
        expect(await page.locator(".cm-note-table-grid").count()).toBe(0);
        await page.evaluate(text => window.tableTest.mount(text, { readOnly: true }), table);
        expect(await page.locator(".cm-note-table-grid table").count()).toBe(1);
        await page.locator(".cm-note-table-grid td").first().click();
        expect(await page.locator(".cm-note-table-input").count()).toBe(0);
        expect(await page.evaluate(() => window.tableTest.text())).toBe(table);

        await page.evaluate(text => window.tableTest.mount(text), table);
        await cell(page, 1, 0);
        await page.keyboard.press("Alt+F10");
        expect(await page.getByRole("button", { name: "Add row", exact: true }).evaluate(element => document.activeElement === element)).toBe(true);
        await page.keyboard.press("Enter");
        expect(await page.locator(".cm-note-table-grid tr").count()).toBe(4);
        await page.getByRole("button", { name: "Delete row", exact: true }).click();
        expect(await page.locator(".cm-note-table-grid tr").count()).toBe(3);

        await page.evaluate(text => window.tableTest.mount(text), table);
        input = await cell(page, 1, 0);
        await input.evaluate((element: HTMLInputElement) => {
            element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
            element.value = "鴉";
            element.setSelectionRange(1, 1);
            element.dispatchEvent(new InputEvent("input", { bubbles: true, data: "鴉", isComposing: true }));
        });
        expect(await page.evaluate(() => window.tableTest.text())).toBe(table);
        const remote = table.indexOf("gold");
        await page.evaluate(position => window.tableTest.remote([{ from: position, to: position + 4, insert: "coin" }]), remote);
        expect(await input.evaluate(element => document.activeElement === element)).toBe(true);
        expect(await input.inputValue()).toBe("鴉");
        expect(await input.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(1);
        await input.evaluate(element => element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "鴉" })));
        expect(await page.evaluate(() => window.tableTest.text())).toBe(table.replace("crow", "鴉").replace("gold", "coin"));

        await page.evaluate(text => window.tableTest.mount(text), table);
        await page.locator(".cm-content").focus();
        await page.evaluate(() => window.tableTest.select(0));
        await page.keyboard.press("ArrowDown");
        expect(await page.locator(".cm-note-table-grid tr").first().locator(".cm-note-table-input:focus").count()).toBe(1);
        await page.keyboard.press("ArrowUp");
        expect(await page.locator(".cm-content:focus").count()).toBe(1);

        const ending = table.slice(0, table.indexOf("\n\nafter"));
        await page.evaluate(text => window.tableTest.mount(text), ending);
        await cell(page, 2, 1);
        await page.keyboard.press("Enter");
        expect(await page.evaluate(() => window.tableTest.text())).toBe(`${ending}\n`);
        expect(await page.locator(".cm-content:focus").count()).toBe(1);

        const wide = `| ${Array(8).fill("wide heading").join(" | ")} |\n| ${Array(8).fill("---").join(" | ")} |\n| ${Array(8).fill("value").join(" | ")} |`;
        await page.evaluate(text => {
            document.getElementById("editor")!.style.width = "300px";
            window.tableTest.mount(text);
        }, wide);
        expect(await page.locator(".cm-note-table-scroll").evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
        expect(await page.locator(".cm-scroller").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    } finally {
        try { await context?.close(); } finally {
            server?.stop(true);
            await rm(profile, { recursive: true, force: true });
        }
    }
}, 30_000);
