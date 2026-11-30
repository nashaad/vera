import { EditorBuffer } from "../../../extensions/notes/browser/editor-buffer.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import type { EditorConformanceAdapter } from "./editor-conformance-suite.ts";

export function openPageEditor(text: string): EditorConformanceAdapter {
    const restore = installDOM();
    const parent = document.createElement("div");
    document.body.append(parent);
    const buffer = new EditorBuffer(parent, text, () => {});
    return {
        edit(from, to, insert) {
            buffer.view.dispatch({ changes: { from, to, insert }, userEvent: "input.type" });
        },
        paste(from, to, insert) {
            buffer.view.dispatch({ changes: { from, to, insert }, userEvent: "input.paste" });
        },
        text: () => buffer.getText(),
        cleanup() {
            buffer.destroy();
            restore();
        },
    };
}
