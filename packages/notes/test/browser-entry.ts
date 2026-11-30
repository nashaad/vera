import { applyRemoteChange, getText, mountEditor, type SourceChange } from "../src/index";
import type { EditorView } from "@codemirror/view";

interface BrowserHarness {
    mount: (text: string, readOnly?: boolean, source?: boolean) => void;
    text: () => string;
    selection: () => number;
    select: (position: number) => void;
    remote: (changes: readonly SourceChange[]) => void;
    changes: () => string[];
}

declare global {
    interface Window { notesTest: BrowserHarness; }
}

let view: EditorView;
let changes: string[] = [];
window.notesTest = {
    mount(text, readOnly = false, source = false) {
        view?.destroy();
        changes = [];
        const parent = document.getElementById("editor");
        if (!parent) throw new Error("Missing editor parent");
        view = mountEditor(parent, {
            text,
            readOnly,
            source,
            onChange: next => changes.push(next),
            widgets: {
                demo: ({ source, replace }) => {
                    const button = document.createElement("button");
                    button.className = "test-widget";
                    button.textContent = source.includes("updated") ? "Updated widget" : "Update widget";
                    button.addEventListener("click", () => replace("```demo\nupdated\n```"));
                    return button;
                },
            },
            resolveEmbed: target => {
                const element = document.createElement("div");
                element.className = "test-embed";
                element.textContent = `Embed: ${target}`;
                return element;
            },
        });
    },
    text: () => getText(view),
    selection: () => view.state.selection.main.head,
    select: position => view.dispatch({ selection: { anchor: position } }),
    remote: changes => applyRemoteChange(view, changes),
    changes: () => changes,
};
