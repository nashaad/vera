import { expect, test } from "bun:test";
import { forceParsing } from "@codemirror/language";
import { mountEditor } from "../src";
import { installDOM } from "./dom";

test("table styles retain note typography and block images align with text", () => {
    const restore = installDOM();
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = mountEditor(parent, {
        text: "Text\n\n| Bird | Code |\n| --- | ---: |\n| Crow | `sail` |\n\n![[crow.png]]\n",
        resolveImageEmbed: () => {
            const image = document.createElement("img");
            return { element: image, image };
        },
    });
    try {
        expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
        const table = view.dom.querySelector<HTMLElement>(".cm-note-table")!;
        const header = table.querySelector<HTMLElement>("th")!;
        const code = table.querySelector<HTMLElement>(".cm-note-inline-code")!;
        const block = view.dom.querySelector<HTMLElement>(".cm-note-block-widget:has(> .cm-note-image-frame)")!;
        expect(table).toBeTruthy();
        expect(getComputedStyle(table).fontFamily).not.toBe("monospace");
        expect(getComputedStyle(table).backgroundColor).not.toBe("rgba(128, 128, 128, 0.12)");
        expect(getComputedStyle(header).textAlign).toBe("left");
        expect(getComputedStyle(code).fontFamily).toBe("monospace");
        const line = view.dom.querySelector<HTMLElement>(".cm-line")!;
        expect(block.classList.contains("cm-line")).toBe(false);
        expect(getComputedStyle(block).paddingLeft).toBe(getComputedStyle(line).paddingLeft);
    } finally {
        view.destroy();
        restore();
    }
});
