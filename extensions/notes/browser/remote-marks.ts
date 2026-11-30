import { EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { remoteChange } from "../../../packages/notes/src/editor.ts";

export interface RemoteMark {
    start: number;
    end: number;
    author: string;
    rev: number;
}

interface LineMark {
    pos: number;
    author: string;
    rev: number;
}

const addMarks = StateEffect.define<readonly RemoteMark[]>();

class Label extends WidgetType {
    constructor(readonly text: string) { super(); }
    override eq(other: Label): boolean { return this.text === other.text; }
    toDOM(): HTMLElement {
        const label = document.createElement("span");
        label.className = "notes-remote-label";
        label.textContent = this.text;
        label.contentEditable = "false";
        return label;
    }
}

function documentOffset(state: EditorState, offset: number): number {
    let low = 1;
    let high = state.doc.lines;
    const extra = state.lineBreak.length - 1;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (state.doc.line(mid).from + (mid - 1) * extra <= offset) low = mid;
        else high = mid - 1;
    }
    const line = state.doc.line(low);
    return Math.min(line.to, line.from + offset - line.from - (low - 1) * extra);
}

function kind(author: string): string {
    if (author === "person" || author === "user") return "person";
    if (author.startsWith("agent:")) return "agent";
    if (author.startsWith("editor:")) return "editor";
    throw new RangeError("Invalid remote mark author");
}

function decorations(marks: readonly LineMark[]): DecorationSet {
    const ranges = marks.flatMap(mark => [
        Decoration.line({ class: "notes-remote-line" }).range(mark.pos),
        Decoration.widget({ widget: new Label(`${kind(mark.author)}, rev ${mark.rev}`), side: -1 }).range(mark.pos),
    ]);
    return Decoration.set(ranges, true);
}

interface MarkState {
    marks: readonly LineMark[];
    decorations: DecorationSet;
}

const field = StateField.define<MarkState>({
    create: () => ({ marks: [], decorations: Decoration.none }),
    update(value, transaction) {
        let marks = value.marks;
        if (transaction.docChanged && marks.length > 0) {
            const touched = new Set<number>();
            if (!transaction.annotation(remoteChange)) {
                transaction.changes.iterChangedRanges((from, to) => {
                    const first = transaction.startState.doc.lineAt(from).number;
                    const last = transaction.startState.doc.lineAt(to).number;
                    for (let number = first; number <= last; number++) touched.add(number);
                });
            }
            const mapped = new Map<number, LineMark>();
            for (const mark of marks) {
                if (touched.has(transaction.startState.doc.lineAt(mark.pos).number)) continue;
                const pos = transaction.state.doc.lineAt(transaction.changes.mapPos(mark.pos, 1)).from;
                const previous = mapped.get(pos);
                if (!previous || previous.rev < mark.rev) mapped.set(pos, { ...mark, pos });
            }
            marks = [...mapped.values()];
        }
        for (const effect of transaction.effects) {
            if (!effect.is(addMarks)) continue;
            const byLine = new Map(marks.map(mark => [mark.pos, mark]));
            for (const mark of effect.value) {
                const from = documentOffset(transaction.state, mark.start);
                const to = documentOffset(transaction.state, mark.end);
                const first = transaction.state.doc.lineAt(from).number;
                const last = transaction.state.doc.lineAt(mark.end === mark.start ? to : Math.max(from, to - 1)).number;
                for (let number = first; number <= last; number++) {
                    const pos = transaction.state.doc.line(number).from;
                    const previous = byLine.get(pos);
                    if (!previous || previous.rev <= mark.rev) byLine.set(pos, { pos, author: mark.author, rev: mark.rev });
                }
            }
            marks = [...byLine.values()];
        }
        if (marks === value.marks) return value;
        return { marks, decorations: decorations(marks) };
    },
    provide: state => EditorView.decorations.from(state, value => value.decorations),
});

export const remoteMarks: Extension = [field, EditorView.baseTheme({
    ".notes-remote-line": {
        backgroundColor: "var(--vera-surface-hover)",
        borderLeft: "calc(var(--vera-space) * 0.75) solid var(--vera-focus)",
    },
    ".notes-remote-label": {
        float: "right",
        color: "var(--vera-focus)",
        fontSize: "var(--vera-font-size-label)",
        fontWeight: "500",
        paddingLeft: "calc(var(--vera-space) * 2)",
        userSelect: "none",
    },
})];

export function remoteMarksChanged(before: EditorState, after: EditorState): boolean {
    const previous = before.field(field).marks;
    const next = after.field(field).marks;
    return previous !== next && (previous.length > 0 || next.length > 0);
}

export function remoteMarksIntersect(view: EditorView, from: number, to: number): boolean {
    return view.state.field(field).marks.some(mark => {
        const line = view.state.doc.lineAt(mark.pos);
        return line.from <= to && line.to >= from;
    });
}

export function addRemoteMarks(view: EditorView, marks: readonly RemoteMark[]): void {
    const length = view.state.sliceDoc().length;
    for (const mark of marks) {
        if (!Number.isInteger(mark.start) || !Number.isInteger(mark.end) || mark.start < 0
            || mark.end < mark.start || mark.end > length || !Number.isSafeInteger(mark.rev) || mark.rev < 0) {
            throw new RangeError("Invalid remote mark");
        }
        kind(mark.author);
    }
    view.dispatch({ effects: addMarks.of(marks) });
}
