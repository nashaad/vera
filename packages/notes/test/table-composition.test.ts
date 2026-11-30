import { expect, test } from "bun:test";
import { applyRemoteChange, getText, mountEditor } from "../src/index";
import { installDOM } from "./dom";

for (const ending of ["\n", "\r\n"]) {
    test(`@core composition survives remote cell and row edits with ${JSON.stringify(ending)}`, () => {
        const restore = installDOM();
        const original = ["Top", "", "| Bird | Link |", "| --- | --- |", "| Crow | one |", "| Jay | two |", ""].join(ending);
        const view = mountEditor(document.body, { text: original });
        try {
            view.dom.querySelector<HTMLElement>(".cm-note-table-grid td")!.click();
            const input = view.dom.querySelector<HTMLInputElement>(".cm-note-table-input")!;
            input.setSelectionRange(2, 3);
            input.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true }));
            input.value = "Crów";
            input.setSelectionRange(3, 3);
            input.dispatchEvent(new window.Event("input", { bubbles: true }));
            const current = getText(view);
            const at = current.indexOf("Crow") + 4;
            applyRemoteChange(view, [{ from: at, to: at, insert: "s" }]);
            const withRemoteCell = getText(view);
            const row = withRemoteCell.indexOf("| Crows");
            applyRemoteChange(view, [{ from: row, to: row, insert: `| Owl | three |${ending}` }]);
            expect(document.activeElement).toBe(input);
            expect(input.value).toBe("Crów");
            input.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true }));
            expect(input.value).toBe("Cróws");
            expect(document.activeElement).toBe(input);
            expect([input.selectionStart, input.selectionEnd]).toEqual([3, 3]);
            expect(getText(view)).toBe(original.replace("| Crow | one |", `| Owl | three |${ending}| Cróws | one |`));
        } finally {
            view.destroy();
            restore();
        }
    });
}
