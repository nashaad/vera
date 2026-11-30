import { getText, mountEditor } from "../src/index";
import type { EditorView } from "@codemirror/view";

interface TableKeyBenchmarkHarness {
    mount(text: string, position: number): void;
    text(): string;
}

declare global {
    interface Window { tableKeyBenchmark: TableKeyBenchmarkHarness; }
}

let view: EditorView | undefined;
window.tableKeyBenchmark = {
    mount(text, position) {
        view?.destroy();
        view = mountEditor(document.getElementById("editor")!, { text });
        view.dispatch({ selection: { anchor: position } });
        view.focus();
    },
    text() {
        if (!view) throw new Error("Editor is not mounted");
        return getText(view);
    },
};
