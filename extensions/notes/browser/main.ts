import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export function mount(root: HTMLElement): () => void {
    const editor = new EditorView({
        state: EditorState.create({ doc: "The crow charts a course for the island." }),
        parent: root,
    });
    return () => editor.destroy();
}
