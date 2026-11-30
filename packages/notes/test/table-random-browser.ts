import { expect } from "bun:test";
import type { Page } from "playwright-core";
import type {} from "./table-typing-browser-entry";

export async function runRandomTableTyping(page: Page): Promise<void> {
    let seed = 0x174b35;
    const next = (limit: number) => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        seed >>>= 0;
        return seed % limit;
    };
    const keys = ["Enter", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"];
    const letters = "abcdefghijklmnopqrstuvwxyz";
    for (let run = 0; run < 300; run++) {
        const ending = next(2) ? "\r\n" : "\n";
        const first = ["Top", "", "| Bird |", "| --- |", "| Crow |", "", "Middle"];
        const second = ["", "| Ship |", "| --- |", "| Sea |", "", "After"];
        const original = [...first, ...(next(2) ? second : ["", "After"])].join(ending);
        const normalized = original.replace(/\r\n/g, "\n");
        const lines = normalized.split("\n");
        const line = next(lines.length);
        const position = lines.slice(0, line).reduce((sum, item) => sum + item.length + 1, 0) + next(lines[line]!.length + 1);
        const surface: "package" | "buffer" = next(2) ? "package" : "buffer";
        await page.evaluate(({ original, surface, position }) => {
            window.tableTyping.mount(original, surface);
            window.tableTyping.select(position);
        }, { original, surface, position });
        const retained: string[] = [];
        for (let part = 0; part < 3; part++) {
            const key = keys[next(keys.length)]!;
            const before = await page.evaluate(() => window.tableTyping.text());
            await page.keyboard.press(key);
            const afterKey = await page.evaluate(() => window.tableTyping.text());
            for (let index = retained.length - 1; index >= 0; index--) {
                const word = retained[index]!;
                if (afterKey.includes(word)) continue;
                expect(key, `run ${run}: lost ${word}`).toBe("Backspace");
                expect(before.includes(word), `run ${run}: missing prior word`).toBe(true);
                expect(afterKey.includes(word.slice(0, -1)), `run ${run}: backspace removed more than one character`).toBe(true);
                retained.splice(index, 1);
            }
            const editing = await page.evaluate(() => !!document.activeElement?.closest(".cm-editor"));
            if (!editing) {
                const current = await page.evaluate(() => window.tableTyping.selection());
                await page.evaluate(position => window.tableTyping.select(position), current.head);
            }
            await page.keyboard.press("End");
            const word = Array.from({ length: 8 }, () => letters[next(letters.length)]).join("");
            await page.keyboard.type(` ${word}`);
            retained.push(word);
            const value = await page.evaluate(() => window.tableTyping.text());
            for (const expected of retained) {
                expect(value.includes(expected), JSON.stringify({ run, part, surface, key, expected, before, afterKey, value })).toBe(true);
            }
        }
    }
}
