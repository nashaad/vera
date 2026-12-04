import { ViewPlugin, type EditorView } from "@codemirror/view";

// remote-marks finds tables by these names; this must come before remoteMarks so its measure runs first.
export const tableGridNames = ViewPlugin.fromClass(class {
    constructor(view: EditorView) { this.tag(view); }
    update(update: { view: EditorView }): void { this.tag(update.view); }
    private tag(view: EditorView): void {
        view.requestMeasure({
            key: this,
            read: () => {
                for (const table of view.dom.querySelectorAll<HTMLElement>(".notes-table[data-from][data-to]")) {
                    table.classList.add("cm-note-table-grid");
                    table.dataset.noteFrom = table.dataset.from;
                    table.dataset.noteTo = table.dataset.to;
                }
            },
        });
    }
});
