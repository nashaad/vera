export { mount } from "../../../extensions/notes/browser/main";
import { EditorView } from "@codemirror/view";
import { isolateHistory, undo } from "@codemirror/commands";

(window as any).__notesBenchFind = (element: Element) => {
    const editor = element.closest<HTMLElement>(".cm-editor");
    return editor ? EditorView.findFromDOM(editor) : null;
};
(window as any).__notesBenchMain = () => {
    for (const element of document.querySelectorAll(".cm-content")) {
        const view = (window as any).__notesBenchFind(element);
        if (view && !view.state.readOnly) return view;
    }
    return null;
};
(window as any).__notesBenchUndo = () => undo((window as any).__notesBenchMain());
(window as any).__notesBenchSoak = async () => {
    const view = (window as any).__notesBenchMain() as EditorView;
    if (!view) throw new Error("Main editor not found");
    let position = Math.floor(view.state.doc.length / 2);
    view.dispatch({ selection: { anchor: position } });
    view.focus();
    for (let index = 0; index < 2000; index++) {
        view.dispatch({
            changes: { from: position, insert: "x" },
            selection: { anchor: position + 1 },
            userEvent: "input.type",
            annotations: index === 0 ? isolateHistory.of("before") : index === 1999 ? isolateHistory.of("after") : undefined,
        });
        position++;
        if (index % 20 === 19) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
};
