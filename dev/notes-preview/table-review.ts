import type {EditorState} from "@codemirror/state";
import type {TableCellMarker} from "@corvines/markdown-editor";
import {ChangeMarker} from "./markers";
import {hunks, inspectDraft, type Edit} from "./incoming";

export interface TableReviewContext {
    base: string;
    saved: string;
    apply: (group: Edit[]) => void;
}

export function tableReviewMarkers(context: TableReviewContext) {
    return (state: EditorState): TableCellMarker[] => {
        const pending: TableCellMarker[] = [];
        const draft = state.doc.toString();
        for (const group of hunks(context.base, context.saved)) {
            const states = group.map(edit => inspectDraft(context.base, draft, edit));
            const change = states.find(result => result.state === "ready");
            if (change) pending.push({at: change.from, marker: new ChangeMarker(group, context.base, context.apply, states.some(result => result.state === "overlap"))});
        }
        return pending;
    };
}
