import { expect } from "bun:test";
import type { Page } from "../../../packages/notes/test/browser-types";
import type {} from "./note-view-typing-browser-entry.ts";
import { runNoteViewLookCase } from "./table-look-browser-cases";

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

            for (const delay of [0, 30]) {
                const prefix = ["Top", "", ""].join(ending);
                const table = ["| Bird |", "| --- |", "| Crow |"].join(ending);
                await page.evaluate(text => window.noteViewTyping.mount(text), prefix);
                await page.evaluate(pos => window.noteViewTyping.select(pos), prefix.replace(/\r\n/g, "\n").length);
                for (const [index, line] of ["| Bird |", "| --- |", "| Crow |"].entries()) {
                    if (index > 0) await page.keyboard.press("Enter");
                    await page.keyboard.type(line, { delay });
                }
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(prefix + table);
                const head = (prefix + table).replace(/\r\n/g, "\n").length;
                expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: head, head });
                expect(await page.locator(".cm-note-table-grid").count()).toBe(0);
                await page.keyboard.press("Enter");
                await page.waitForTimeout(650);
                await page.keyboard.type("| Jay |", { delay });
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(`${prefix}${table}${ending}| Jay |`);
                expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: head + 8, head: head + 8 });
                await page.keyboard.press("Meta+z");
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(`${prefix}${table}${ending}`);

                for (const syntax of ["![[Bird]]", "![Bird](bird.png)", "> [!note] Title", "```custom\nbird\n```"]) {
                    const beforeTyping = prefix + syntax.replace(/\n/g, ending);
                    await page.evaluate(text => window.noteViewTyping.mount(text), prefix);
                    await page.evaluate(pos => window.noteViewTyping.select(pos), prefix.replace(/\r\n/g, "\n").length);
                    for (const [index, line] of syntax.split("\n").entries()) {
                        if (index > 0) await page.keyboard.press("Enter");
                        await page.keyboard.type(line, { delay });
                    }
                    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(beforeTyping);
                    await page.waitForTimeout(550);
                    await page.keyboard.type(" hello world", { delay });
                    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(`${beforeTyping} hello world`);
                    const typedHead = beforeTyping.replace(/\r\n/g, "\n").length + 12;
                    expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: typedHead, head: typedHead });
                    await page.keyboard.press("Meta+z");
                    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(beforeTyping);
                }
            }

            const jumpLines = [...Array(80).fill("Crow charts the harbor."), "", "| Bird |", "| --- |", "| Crow |", "", ...Array(80).fill("A quiet sea.")];
            const jumpText = jumpLines.join(ending);
            const jumpPosition = jumpLines.join("\n").indexOf("| Crow") + 2;
            for (const delay of [0, 30]) {
                await page.evaluate(text => window.noteViewTyping.mount(text), jumpText);
                await page.evaluate(pos => {
                    document.querySelector<HTMLElement>(".cm-editor")!.style.height = "180px";
                    window.noteViewTyping.jump(pos);
                }, jumpPosition);
                await page.waitForFunction(() => document.querySelector<HTMLElement>(".cm-scroller")!.scrollTop > 0 && !!document.querySelector(".cm-note-table-grid"));
                await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
                const beforeScroll = await page.locator(".cm-scroller").evaluate((element: HTMLElement) => element.scrollTop);
                await page.keyboard.type("X", { delay });
                await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
                const afterScroll = await page.locator(".cm-scroller").evaluate((element: HTMLElement) => element.scrollTop);
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(jumpText.replace("| Crow", "| XCrow"));
                expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: jumpPosition + 1, head: jumpPosition + 1 });
                expect(Math.abs(afterScroll - beforeScroll)).toBeLessThan(20);
                await page.keyboard.press("Meta+z");
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(jumpText);
            }

            for (const pasted of ["pasted words", "| Jay | two |"]) {
                await page.evaluate(text => window.noteViewTyping.mount(text), original);
                await page.evaluate(pos => window.noteViewTyping.select(pos), position);
                await page.evaluate(value => {
                    const clipboard = new DataTransfer();
                    clipboard.setData("text/plain", value);
                    document.querySelector(".cm-content")!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
                }, pasted);
                const separator = pasted.startsWith("|") ? "" : ending;
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original.replace(`${ending}${ending}After`, `${ending}${separator}${pasted}${ending}After`));
                const head = position + pasted.length + (separator ? 1 : 0);
                expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: head, head });
                await page.keyboard.press("Meta+z");
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original);
            }

            for (const delay of [0, 30]) {
                await page.evaluate(text => window.noteViewTyping.mount(text), original);
                await page.evaluate(pos => window.noteViewTyping.select(pos), position);
                await page.keyboard.type("| Jay | two |", { delay });
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original.replace(`${ending}${ending}After`, `${ending}| Jay | two |${ending}After`));
                const rowHead = position + "| Jay | two |".length;
                expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: rowHead, head: rowHead });
                await page.keyboard.press("Meta+z");
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original);

                const unpiped = ["Top", "", "Bird | Link", "--- | ---", "Crow | one", "", "After"].join(ending);
                const blank = unpiped.replace(/\r\n/g, "\n").indexOf("\n\nAfter") + 1;
                await page.evaluate(text => window.noteViewTyping.mount(text), unpiped);
                await page.evaluate(pos => window.noteViewTyping.select(pos), blank);
                await page.keyboard.type("hello world", { delay });
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(unpiped.replace(`${ending}${ending}After`, `${ending}hello world${ending}After`));
                expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: blank + 11, head: blank + 11 });
                await page.keyboard.press("Meta+z");
                expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(unpiped);
            }

            const finalTable = ["Top.", "", "| Bird |", "| --- |", "| Crow |"].join(ending);
            const finalLength = finalTable.replace(/\r\n/g, "\n").length;
            await page.evaluate(text => window.noteViewTyping.mount(text), finalTable);
            await page.evaluate(() => window.noteViewTyping.select(0));
            expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
            await page.keyboard.press("Meta+a");
            expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: 0, head: finalLength });
            await page.keyboard.type("x");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe("x");
            expect(await page.evaluate(() => window.noteViewTyping.selection())).toEqual({ anchor: 1, head: 1 });
            await page.keyboard.press("Meta+z");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(finalTable);
            expect(await page.locator(".cm-note-table-grid").count()).toBe(1);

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
            expect(await composing.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([1, 1]);
            await page.keyboard.press("Meta+z");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(remote);
            expect(await composing.inputValue()).toBe("Crow");
            await cdp.detach();

            await page.evaluate(text => window.noteViewTyping.mount(text), original);
            await page.locator(".cm-note-table-grid td").first().click();
            const markedComposition = page.locator(".cm-note-table-grid input");
            await markedComposition.press("Meta+a");
            const markedCdp = await page.context().newCDPSession(page);
            await markedCdp.send("Input.imeSetComposition", { text: "é", selectionStart: 1, selectionEnd: 1 });
            const otherCell = original.replace("| Crow | one |", "| Crow | shore |");
            const otherCellStart = otherCell.indexOf("shore");
            await page.evaluate(({ value, from }) => window.noteViewTyping.remote(value, from, from + 5), { value: otherCell, from: otherCellStart });
            await page.waitForFunction(expected => window.noteViewTyping.text() === expected, otherCell, { timeout: 6000 });
            await page.waitForFunction(() => !!document.querySelector(".cm-note-table-grid .notes-remote-table-label"));
            expect(await markedComposition.inputValue()).toBe("é");
            expect(await markedComposition.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([1, 1]);
            await markedCdp.send("Input.insertText", { text: "é" });
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(otherCell.replace("Crow", "é"));
            expect(await markedComposition.inputValue()).toBe("é");
            expect(await markedComposition.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([1, 1]);
            await page.keyboard.press("Meta+z");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(otherCell);
            expect(await markedComposition.inputValue()).toBe("Crow");
            await markedCdp.detach();

            await page.evaluate(text => window.noteViewTyping.mount(text), original);
            await page.locator(".cm-note-table-grid td").first().click();
            const savedInput = page.locator(".cm-note-table-grid input");
            await savedInput.press("Meta+a");
            await page.keyboard.type("big  ");
            const partialSave = original.replace("Crow", "big  ");
            await page.keyboard.press("Meta+s");
            await page.waitForFunction(expected => window.noteViewTyping.saved() === expected, partialSave, { timeout: 5000 });
            expect(await savedInput.inputValue()).toBe("big  ");
            await page.keyboard.type("bird");
            expect(await savedInput.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([9, 9]);
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original.replace("Crow", "big  bird"));
            await page.keyboard.press("Meta+z");
            expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(original);
            expect(await savedInput.inputValue()).toBe("Crow");

            await runMarkedTableTypingAroundCase(page, ending);
            await runMarkedTableCase(page, ending);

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

            await runNoteViewLookCase(page, ending);
        }
    } finally {
        await page.evaluate(() => window.noteViewTyping.destroy());
    }
}

export async function runMarkedTableTypingAroundCase(page: Page, ending: string): Promise<void> {
    const original = [
        "Above.", "", "| Bird | Link |", "| --- | --- |", "| Crow | one |", "",
        "Below.", "", "| Tree | Color |", "| --- | --- |", "| Oak | green |", "", "Tail.",
    ].join(ending);
    await page.evaluate(text => window.noteViewTyping.mount(text), original);
    const marked = original.replace("Crow", "Rook");
    const markStart = marked.indexOf("Rook");
    await page.evaluate(({ value, from }) => window.noteViewTyping.remote(value, from, from + 4), { value: marked, from: markStart });
    await page.waitForFunction(expected => window.noteViewTyping.text() === expected, marked, { timeout: 6000 });

    const grids = page.locator(".cm-note-table-grid");
    const assertMarkedGrid = async () => {
        expect(await grids.count()).toBe(2);
        await page.waitForFunction(() => document.querySelector(".cm-note-table-grid .notes-remote-table-label")?.textContent === "agent, rev 2");
        expect(await grids.first().locator(".notes-remote-table-label").textContent()).toBe("agent, rev 2");
        expect(await grids.nth(1).locator(".notes-remote-table-label").count()).toBe(0);
    };
    await assertMarkedGrid();

    await page.evaluate(pos => window.noteViewTyping.select(pos), "Above.".length);
    await page.keyboard.type("!");
    const above = marked.replace("Above.", "Above.!");
    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(above);
    await assertMarkedGrid();
    await page.waitForTimeout(550);

    const belowPosition = above.replace(/\r\n/g, "\n").indexOf("Below.") + "Below.".length;
    await page.evaluate(pos => window.noteViewTyping.select(pos), belowPosition);
    await page.keyboard.type("?");
    const below = above.replace("Below.", "Below.?");
    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(below);
    await assertMarkedGrid();
    await page.waitForTimeout(550);

    await grids.nth(1).locator("td").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type("s");
    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(below.replace("Oak", "Oaks"));
    await assertMarkedGrid();
    await page.keyboard.press("Meta+z");
    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(below);
    await assertMarkedGrid();

    await page.evaluate(() => window.noteViewTyping.select(0));
    await page.keyboard.press("Meta+z");
    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(above);
    await assertMarkedGrid();
    await page.keyboard.press("Meta+z");
    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(marked);
    await assertMarkedGrid();
}

export async function runMarkedTableCase(page: Page, ending: string): Promise<void> {
    const original = ["Top.", "", "| Bird | Link |", "| --- | --- |", "| Crow | one |", "| Jay | two |", "", "After words.", ""].join(ending);
    await page.evaluate(text => window.noteViewTyping.mount(text), original);
    const marked = original.replace("Crow", "Rook");
    const markStart = marked.indexOf("Rook");
    await page.evaluate(({ value, from }) => window.noteViewTyping.remote(value, from, from + 4), { value: marked, from: markStart });
    await page.waitForFunction(expected => window.noteViewTyping.text() === expected, marked, { timeout: 6000 });
    await page.waitForTimeout(100);
    expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
    expect(await page.locator(".notes-remote-label").count()).toBe(1);
    const markedHeader = marked.replace("Bird", "Flight");
    const headerStart = markedHeader.indexOf("Flight");
    await page.evaluate(({ value, from }) => window.noteViewTyping.remote(value, from, from + 6), { value: markedHeader, from: headerStart });
    await page.waitForFunction(expected => window.noteViewTyping.text() === expected, markedHeader, { timeout: 6000 });
    await page.waitForTimeout(200);
    expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
    expect(await page.locator(".cm-note-table-grid .notes-remote-table-label").allTextContents()).toEqual(["agent, rev 3"]);
    const shiftedMark = `A new paragraph${ending}${ending}${markedHeader}`;
    await page.evaluate(text => window.noteViewTyping.remote(text, 0, 15), shiftedMark);
    await page.waitForFunction(expected => window.noteViewTyping.text() === expected, shiftedMark, { timeout: 6000 });
    await page.waitForTimeout(100);
    expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
    expect(await page.locator(".cm-note-table-grid .notes-remote-table-label").count()).toBe(1);
    expect(await page.locator(".cm-note-table-grid .notes-remote-table-label").textContent()).toBe("agent, rev 3");
    await page.locator(".cm-note-table-grid td").first().click();
    const markedInput = page.locator(".cm-note-table-grid input");
    await markedInput.press("End");
    await page.keyboard.type("s");
    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(shiftedMark.replace("Rook", "Rooks"));
    expect(await markedInput.inputValue()).toBe("Rooks");
    expect(await markedInput.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([5, 5]);
    expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
    await page.keyboard.press("Meta+z");
    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(shiftedMark);
    expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
    await page.locator(".cm-note-table-grid th").first().click();
    expect(await page.locator(".cm-note-table-grid input").inputValue()).toBe("Flight");
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(shiftedMark.replace("Flight", "Flight!"));
    expect(await page.locator(".cm-note-table-grid").count()).toBe(1);
    await page.waitForFunction(() => !document.querySelector(".notes-remote-table-label"), undefined, { timeout: 5000 });
}
