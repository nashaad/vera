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

    test(`@core composition preserves its cell across a remote row replacement with ${JSON.stringify(ending)}`, () => {
        const restore = installDOM();
        const original = ["Top", "", "| Bird | Link |", "| --- | --- |", "| Crow | one |", ""].join(ending);
        const view = mountEditor(document.body, { text: original });
        try {
            view.dom.querySelector<HTMLElement>(".cm-note-table-grid td")!.click();
            const input = view.dom.querySelector<HTMLInputElement>(".cm-note-table-input")!;
            input.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true }));
            input.value = "é";
            input.setSelectionRange(1, 1);
            input.dispatchEvent(new window.Event("input", { bubbles: true }));
            const from = original.indexOf("| Crow | one |");
            applyRemoteChange(view, [{ from, to: from + "| Crow | one |".length, insert: "| Crow | shore |" }]);
            expect(document.activeElement).toBe(input);
            expect(input.value).toBe("é");
            input.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true }));
            expect(getText(view)).toBe(original.replace("| Crow | one |", "| é | shore |"));
            expect([input.selectionStart, input.selectionEnd]).toEqual([1, 1]);
        } finally {
            view.destroy();
            restore();
        }
    });

    test(`@core remote cell padding preserves the active input with ${JSON.stringify(ending)}`, () => {
        const restore = installDOM();
        const original = ["Top", "", "| Bird | Link |", "| --- | --- |", "| Crow | one |", ""].join(ending);
        const view = mountEditor(document.body, { text: original });
        try {
            view.dom.querySelector<HTMLElement>(".cm-note-table-grid td")!.click();
            const input = view.dom.querySelector<HTMLInputElement>(".cm-note-table-input")!;
            input.value = "big ";
            input.setSelectionRange(4, 4);
            input.dispatchEvent(new window.Event("input", { bubbles: true }));
            const leading = getText(view).indexOf("big");
            applyRemoteChange(view, [{ from: leading, to: leading, insert: "  " }]);
            const trailing = getText(view).indexOf(" | one |");
            applyRemoteChange(view, [{ from: trailing, to: trailing, insert: " " }]);
            expect(input.value).toBe("big ");
            expect([input.selectionStart, input.selectionEnd]).toEqual([4, 4]);
            input.value = "big bird";
            input.setSelectionRange(8, 8);
            input.dispatchEvent(new window.Event("input", { bubbles: true }));
            expect(getText(view)).toBe(original.replace("| Crow | one |", "|   big bird  | one |"));
            input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }));
            expect(getText(view)).toBe(original.replace("| Crow | one |", "|   Crow  | one |"));
        } finally {
            view.destroy();
            restore();
        }
    });
}
