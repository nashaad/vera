import { expect } from "bun:test";
import type { Page } from "../../../packages/notes/test/browser-types";
import type {} from "./note-view-typing-browser-entry.ts";

export async function runNoteViewTypingCases(page: Page): Promise<void> {
    try {
        for (const ending of ["\n", "\r\n"]) {
            const lines = ["Top.", "", "| Bird | Link |", "| --- | --- |", "| Crow | one |", "| Jay | two |", "", "After words.", ""];
            const original = lines.join(ending);
            const position = lines.join("\n").indexOf("\n\nAfter") + 1;
            await page.evaluate(text => window.noteViewTyping.mount(text), original);
            await page.evaluate(pos => window.noteViewTyping.select(pos), position);
            await page.keyboard.type("hello world", { delay: 30 });
            const paragraph = original.replace(`${ending}${ending}After`, `${ending}${ending}hello world${ending}After`);
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(paragraph);
            expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: position + 12, head: position + 12 });
            await page.waitForFunction(expected => window.noteViewTyping.saved() === expected && window.noteViewTyping.saves().length > 0, paragraph, { timeout: 5000 });
            expect(await page.evaluate(() => window.noteViewTyping.saves().at(-1)!.text)).toBe(paragraph);
            await page.keyboard.press("Meta+z");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original);
            expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: position, head: position });

            await page.evaluate(text => window.noteViewTyping.mount(text), original);
            await page.evaluate(pos => window.noteViewTyping.select(pos), position);
            await page.keyboard.type("hello world");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(paragraph);
            expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: position + 12, head: position + 12 });
            await page.keyboard.press("Meta+z");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original);

            const finalTable = ["Top.", "", "| Bird |", "| --- |", "| Crow |"].join(ending);
            const finalLength = finalTable.replace(/\r\n/g, "\n").length;
            for (const method of ["Meta+ArrowDown", "Control+End", "cell-enter", "cell-down", "click"]) {
                for (const delay of [0, 30]) {
                    await page.evaluate(text => window.noteViewTyping.mount(text), finalTable);
                    await page.evaluate(() => window.noteViewTyping.select(0));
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
                    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(`${finalTable}${ending}${ending}hello world`);
                    expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: finalLength + 13, head: finalLength + 13 });
                    await page.keyboard.press("Meta+z");
                    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(finalTable);
                }
            }

            const fenced = ["Top.", "", "| Bird |", "| --- |", "| Crow |", "", "```custom", "bird", "```"].join(ending);
            for (const key of ["Enter", "ArrowDown"]) {
                for (const delay of [0, 30]) {
                    await page.evaluate(text => window.noteViewTyping.mount(text), fenced);
                    await page.locator(".cm-note-table-grid td").first().click();
                    await page.keyboard.press(key);
                    await page.keyboard.type("hello world", { delay });
                    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(fenced.replace(`${ending}${ending}\`\`\`custom`, `${ending}${ending}hello world${ending}\`\`\`custom`));
                    const expectedPosition = fenced.replace(/\r\n/g, "\n").indexOf("\n\n```custom") + 13;
                    expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: expectedPosition, head: expectedPosition });
                    await page.keyboard.press("Meta+z");
                    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(fenced);
                }
            }

            for (const delay of [0, 30]) {
                await page.evaluate(text => window.noteViewTyping.mount(text), original);
                await page.locator(".cm-note-table-grid td").first().click();
                const input = page.locator(".cm-note-table-grid input");
                await input.press("Meta+a");
                await page.keyboard.type("big ", { delay });
                await page.keyboard.press("Backspace");
                expect(await input.inputValue()).toBe("big");
                await page.keyboard.type("  bird", { delay });
                expect(await input.inputValue()).toBe("big  bird");
                expect(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([9, 9]);
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original.replace("Crow", "big  bird"));
                await page.keyboard.press("Meta+z");
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original);
            }

            await page.evaluate(text => window.noteViewTyping.mount(text), original);
            const remote = original.replace("Top.", "Deck.");
            await page.evaluate(text => window.noteViewTyping.remote(text, 0, 5), remote);
            await page.waitForFunction(expected => window.noteViewTyping.text() === expected && !!document.querySelector(".notes-remote-label"), remote, { timeout: 6000 });
            const cell = page.locator(".cm-note-table-grid tr").nth(1).locator("td").first();
            await cell.click();
            const input = cell.locator(".cm-note-table-input");
            await input.press("Meta+a");
            await page.keyboard.type("big ", { delay: 30 });
            const firstSave = remote.replace("Crow", "big ");
            await page.waitForFunction(expected => window.noteViewTyping.saved() === expected && window.noteViewTyping.saves().length > 0, firstSave, { timeout: 5000 });
            expect(await input.inputValue()).toBe("big ");
            expect(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([4, 4]);
            await page.keyboard.type("black  bird", { delay: 30 });
            const final = remote.replace("Crow", "big black  bird");
            expect(await input.inputValue()).toBe("big black  bird");
            expect(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([15, 15]);
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(final);
            await page.waitForFunction(expected => window.noteViewTyping.saved() === expected, final, { timeout: 5000 });
            expect(await page.evaluate(() => window.noteViewTyping.saves().at(-1)!.text)).toBe(final);

            await page.evaluate(text => window.noteViewTyping.mount(text), original);
            await page.locator(".cm-note-table-grid td").first().click();
            const composing = page.locator(".cm-note-table-grid input");
            await composing.press("Meta+a");
            const cdp = await page.context().newCDPSession(page);
            await cdp.send("Input.imeSetComposition", { text: "é", selectionStart: 1, selectionEnd: 1 });
            await page.evaluate(text => window.noteViewTyping.remote(text, 0, 5), remote);
            await page.waitForFunction(expected => window.noteViewTyping.text() === expected && !!document.querySelector(".notes-remote-label"), remote, { timeout: 6000 });
            expect(await composing.inputValue()).toBe("é");
            await cdp.send("Input.insertText", { text: "é" });
            const composed = remote.replace("Crow", "é");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(composed);
            expect(await composing.inputValue()).toBe("é");
            await cdp.detach();

            await page.evaluate(text => window.noteViewTyping.mount(text), original);
            const marked = original.replace("Crow", "Rook");
            const markStart = marked.indexOf("Rook");
            await page.evaluate(({ value, from }) => window.noteViewTyping.remote(value, from, from + 4), { value: marked, from: markStart });
            await page.waitForFunction(expected => window.noteViewTyping.text() === expected && !!document.querySelector(".notes-remote-label"), marked, { timeout: 6000 });
            await page.waitForFunction(() => !document.querySelector(".cm-note-table-grid"));
            const markedPosition = marked.replace(/\r\n/g, "\n").indexOf("Rook") + 4;
            await page.evaluate(pos => window.noteViewTyping.select(pos), markedPosition);
            await page.keyboard.type("s");
            const editedMark = marked.replace("Rook", "Rooks");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(editedMark);
            expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: markedPosition + 1, head: markedPosition + 1 });
            expect(await page.locator(".cm-note-table-grid").count()).toBe(0);
            await page.keyboard.press("Meta+z");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(marked);
            await page.evaluate(() => window.noteViewTyping.select(0));
            await page.keyboard.press("ArrowRight");
            await page.waitForFunction(() => !!document.querySelector(".cm-note-table-grid") && !document.querySelector(".notes-remote-label"));
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(marked);

            await page.evaluate(text => window.noteViewTyping.mount(text, true), original);
            await page.waitForFunction(() => !!document.querySelector(".notes-conflict-box") && !document.querySelector(".cm-note-table-grid"));
            const conflictPosition = lines.join("\n").indexOf("Crow") + 4;
            await page.evaluate(pos => window.noteViewTyping.select(pos), conflictPosition);
            await page.keyboard.type("s");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original.replace("Crow", "Crows"));
            expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: conflictPosition + 1, head: conflictPosition + 1 });
            await page.keyboard.press("Meta+z");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original);

            await page.evaluate(text => window.noteViewTyping.mountStored(text), original);
            await page.evaluate(pos => window.noteViewTyping.select(pos), position);
            await page.keyboard.type("hello world");
            await page.waitForFunction(expected => window.noteViewTyping.saved() === expected, paragraph, { timeout: 5000 });
            expect(await page.evaluate(() => window.noteViewTyping.stored())).toEqual({ text: paragraph, rev: 2 });
            await page.locator(".cm-note-table-grid td").first().click();
            await page.locator(".cm-note-table-grid input").press("Meta+a");
            await page.keyboard.type("big  bird");
            const storedCell = paragraph.replace("Crow", "big  bird");
            await page.waitForFunction(expected => window.noteViewTyping.saved() === expected, storedCell, { timeout: 5000 });
            expect(await page.evaluate(() => window.noteViewTyping.stored())).toEqual({ text: storedCell, rev: 3 });
        }
    } finally {
        await page.evaluate(() => window.noteViewTyping.destroy());
    }
}
