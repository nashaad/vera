import { expect } from "bun:test";
import type { Page } from "../../../packages/notes/test/browser-types";
import type {} from "./note-view-typing-browser-entry";

export async function runNoteViewLookCase(page: Page, ending: string): Promise<void> {
    const visual = ["Top", "", "| Label | Number |", "| --- | ---: |", "| `bird` | 1 |", "", "![[bird.png]]", "", "Bottom"].join(ending);
    await page.evaluate(text => window.noteViewTyping.mount(text), visual);
    await page.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>(".cm-note-block-widget img");
        return !!image && image.complete && image.naturalWidth > 0;
    });
    const appearance = await page.evaluate(() => {
        const line = document.querySelector<HTMLElement>(".cm-line:not(.cm-note-block-widget)")!;
        const cell = document.querySelector<HTMLElement>(".cm-note-table-grid td")!;
        const header = document.querySelector<HTMLElement>(".cm-note-table-grid th")!;
        const right = document.querySelector<HTMLElement>(".cm-note-table-grid td:last-child")!;
        const code = cell.querySelector<HTMLElement>(".cm-note-inline-code")!;
        const image = document.querySelector<HTMLElement>(".cm-note-block-widget img")!;
        const lineStyle = getComputedStyle(line);
        const cellStyle = getComputedStyle(cell);
        return {
            lineFont: lineStyle.fontFamily,
            cellFont: cellStyle.fontFamily,
            lineSize: lineStyle.fontSize,
            cellSize: cellStyle.fontSize,
            cellBackground: cellStyle.backgroundColor,
            headerBackground: getComputedStyle(header).backgroundColor,
            headerAlign: getComputedStyle(header).textAlign,
            cellAlign: cellStyle.textAlign,
            rightAlign: getComputedStyle(right).textAlign,
            codeBackground: getComputedStyle(code).backgroundColor,
            textLeft: line.getBoundingClientRect().left + parseFloat(lineStyle.paddingLeft),
            imageLeft: image.getBoundingClientRect().left,
        };
    });
    expect(appearance.cellFont).toBe(appearance.lineFont);
    expect(appearance.cellSize).toBe(appearance.lineSize);
    expect(appearance.cellBackground).toBe("rgba(0, 0, 0, 0)");
    expect(appearance.headerBackground).not.toBe(appearance.cellBackground);
    expect(appearance.headerAlign).toBe("left");
    expect(appearance.cellAlign).toBe("left");
    expect(appearance.rightAlign).toBe("right");
    expect(appearance.codeBackground).not.toBe("rgba(0, 0, 0, 0)");
    expect(Math.abs(appearance.imageLeft - appearance.textLeft)).toBeLessThan(1);
    expect(await page.evaluate(() => window.noteViewTyping.text())).toBe(visual);
}
