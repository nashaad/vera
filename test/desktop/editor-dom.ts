import { EditorView } from "@codemirror/view";
import type { Window } from "happy-dom";
import { act } from "react";

// The globals CodeMirror reads, on top of what a React test already installs from the same window.
export function editorGlobals(window: Window): Record<string, unknown> {
    return {
        MutationObserver: window.MutationObserver,
        Element: window.Element,
        Text: window.Text,
        getComputedStyle: window.getComputedStyle.bind(window),
        getSelection: window.getSelection.bind(window),
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    };
}

// The editor loads on first use, so tests wait for it by its accessible name.
export async function waitForEditor(container: Element, label: string): Promise<EditorView> {
    for (let attempt = 0; attempt < 200; attempt++) {
        const content = container.querySelector<HTMLElement>(`.cm-content[aria-label="${label}"]`);
        const view = content && EditorView.findFromDOM(content);
        if (view) return view;
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    throw new Error(`The ${label} editor did not load.`);
}

export function editorView(container: Element, label: string): EditorView | null {
    const content = container.querySelector<HTMLElement>(`.cm-content[aria-label="${label}"]`);
    return content ? EditorView.findFromDOM(content) : null;
}

export async function setEditorText(view: EditorView, text: string): Promise<void> {
    await act(async () => { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); });
}
