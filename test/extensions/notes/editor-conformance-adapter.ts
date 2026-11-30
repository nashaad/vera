import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import type { EditorConformanceAdapter } from "./editor-conformance-suite.ts";

export function openPageEditor(text: string): EditorConformanceAdapter {
    const restore = installDOM();
    const parent = document.createElement("div");
    document.body.append(parent);
    const buffer = new EditorBuffer(parent, text, () => {});
    const editorOffset = (offset: number): number => {
        const separator = buffer.view.state.lineBreak;
        if (separator.length === 1) return offset;
        const source = buffer.getText();
        let adjustment = 0;
        let index = source.indexOf(separator);
        while (index !== -1 && index < offset) {
            if (index + separator.length > offset) throw new Error("Cannot split a line separator.");
            adjustment += separator.length - 1;
            index = source.indexOf(separator, index + separator.length);
        }
        return offset - adjustment;
    };
    return {
        edit(from, to, insert) {
            buffer.view.dispatch({ changes: { from: editorOffset(from), to: editorOffset(to), insert }, userEvent: "input.type" });
        },
        paste(from, to, insert) {
            buffer.view.dispatch({ changes: { from: editorOffset(from), to: editorOffset(to), insert }, userEvent: "input.paste" });
        },
        text: () => buffer.getText(),
        cleanup() {
            buffer.destroy();
            restore();
        },
    };
}
