import { applyRemoteChange, getText, mountEditor, type SourceChange } from "../src/index";
import type { EditorView } from "@codemirror/view";

interface TableBrowserHarness {
    mount: (text: string, options?: { readOnly?: boolean; source?: boolean }) => void;
    text: () => string;
    select: (position: number) => void;
    remote: (changes: readonly SourceChange[]) => void;
    changes: () => string[];
}

declare global {
    interface Window { tableTest: TableBrowserHarness; }
}

let view: EditorView;
let changes: string[] = [];
window.tableTest = {
    mount(text, options = {}) {
        view?.destroy();
        changes = [];
        const parent = document.getElementById("editor");
        if (!parent) throw new Error("Missing editor parent");
        view = mountEditor(parent, { text, ...options, onChange: next => changes.push(next) });
    },
    text: () => getText(view),
    select: position => view.dispatch({ selection: { anchor: position } }),
    remote: edits => applyRemoteChange(view, edits),
    changes: () => changes,
};
