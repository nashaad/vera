import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { runEditorConformance, type EditorConformanceAdapter } from "./editor-conformance-suite.ts";

function open(text: string): EditorConformanceAdapter {
    const restore = installDOM();
    const parent = document.createElement("div");
    document.body.append(parent);
    const buffer = new EditorBuffer(parent, text, () => {}, undefined, [], { source: true });
    const offset = (value: number): number => {
        const separator = buffer.view.state.lineBreak;
        if (separator.length === 1) return value;
        const source = buffer.getText();
        let adjustment = 0;
        let index = source.indexOf(separator);
        while (index !== -1 && index < value) {
            if (index + separator.length > value) throw new Error("Cannot split a line separator.");
            adjustment += separator.length - 1;
            index = source.indexOf(separator, index + separator.length);
        }
        return value - adjustment;
    };
    return {
        edit(from, to, insert) { buffer.view.dispatch({ changes: { from: offset(from), to: offset(to), insert }, userEvent: "input.type" }); },
        paste(from, to, insert) { buffer.view.dispatch({ changes: { from: offset(from), to: offset(to), insert }, userEvent: "input.paste" }); },
        text: () => buffer.getText(),
        cleanup() { buffer.destroy(); restore(); },
    };
}

runEditorConformance("Markdown source", open);
