import { RangeSet, RangeValue, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { diffWords } from "diff";
import type { ConflictChoice, NoteConflict } from "../types.ts";

export interface ConflictBox {
    readonly conflict: NoteConflict;
    readonly anchor: number;
    readonly from?: number;
    readonly to?: number;
    readonly busy?: boolean;
    readonly editDraft?: string;
    readonly refusal?: { readonly code: "paragraph_changed" | "conflict_unanchored"; readonly currentText?: string };
}

export interface ConflictBoxes {
    readonly extension: Extension;
    update(view: EditorView, boxes: readonly ConflictBox[]): void;
    intersects(view: EditorView, from: number, to: number): boolean;
}

type Choose = (id: number, choice: ConflictChoice, text?: string) => void;

class ConflictSpan extends RangeValue {}

const conflictSpan = new ConflictSpan();

interface ConflictDecorations {
    decorations: DecorationSet;
    spans: RangeSet<RangeValue>;
}

class BoxWidget extends WidgetType {
    constructor(readonly box: ConflictBox, readonly onChoose: Choose, readonly onEdit: (id: number, text: string | undefined) => void) { super(); }

    toDOM(): HTMLElement {
        const { conflict, busy, refusal } = this.box;
        const unanchored = conflict.at == null || refusal?.code === "conflict_unanchored";
        const unavailable = unanchored || refusal?.code === "paragraph_changed";
        const box = document.createElement("div");
        box.className = "notes-conflict-box";
        box.contentEditable = "false";
        const header = document.createElement("div");
        header.className = "notes-conflict-header";
        header.textContent = conflict.keptAuthor == null ? "Conflict" : "Conflict with " + conflict.keptAuthor;
        box.append(header);

        const row = (label: string, text: string, base?: string): void => {
            const element = document.createElement("div");
            element.className = "notes-conflict-row";
            const name = document.createElement("span");
            name.className = "notes-conflict-label";
            name.textContent = label;
            const value = document.createElement("span");
            value.className = "notes-conflict-text";
            if (label === "mine" && unavailable) {
                value.contentEditable = "true";
                value.setAttribute("role", "textbox");
                value.setAttribute("aria-label", "Conflict draft");
                value.setAttribute("aria-readonly", "true");
                value.setAttribute("aria-multiline", "true");
                for (const event of ["beforeinput", "paste", "drop"]) {
                    value.addEventListener(event, item => item.preventDefault());
                }
            }
            if (text.length === 0) value.textContent = "(deleted)";
            else if (base === undefined) value.textContent = text;
            else for (const part of diffWords(base, text)) {
                if (part.removed) continue;
                const span = document.createElement("span");
                if (part.added) span.className = "notes-conflict-added";
                span.textContent = part.value;
                value.append(span);
            }
            element.append(name, value);
            box.append(element);
        };
        row("base", conflict.base);
        row("mine", conflict.mine, conflict.base);
        row("suggested", conflict.suggested ?? "Unavailable", conflict.suggested === null ? undefined : conflict.base);
        if (unanchored) {
            const message = document.createElement("p");
            message.className = "notes-conflict-refusal";
            message.textContent = "This conflict cannot be located in the note. Only Keep theirs is available.";
            box.append(message);
        } else if (refusal?.code === "paragraph_changed") {
            const message = document.createElement("p");
            message.className = "notes-conflict-refusal";
            message.textContent = "This paragraph has changed since the conflict was recorded. Copy what you need from your draft, then choose Keep theirs.";
            box.append(message);
            if (refusal.currentText !== undefined) row("current", refusal.currentText);
        }
        const actions = document.createElement("div");
        actions.className = "notes-conflict-actions";
        box.append(actions);
        let pending = !!busy;
        let editing = false;
        const button = (label: string, disabled: boolean, action: () => void): HTMLButtonElement => {
            const element = document.createElement("button");
            element.type = "button";
            element.className = "notes-button";
            element.textContent = label;
            element.disabled = disabled || pending;
            element.addEventListener("click", () => { if (!pending && !element.disabled) action(); });
            actions.append(element);
            return element;
        };
        const choose = (choice: ConflictChoice, text?: string): void => {
            pending = true;
            for (const element of box.querySelectorAll("button")) element.disabled = true;
            this.onChoose(conflict.id, choice, text);
        };
        button("Keep theirs", false, () => choose("theirs"));
        button("Use mine", unavailable, () => choose("mine"));
        button("Use suggested", unavailable || conflict.suggested === null, () => choose("suggested"));
        const edit = (value: string, focus: boolean): void => {
            if (editing) return;
            editing = true;
            actions.hidden = true;
            const editor = document.createElement("div");
            editor.className = "notes-conflict-editor";
            const textarea = document.createElement("textarea");
            textarea.setAttribute("aria-label", "Edit conflict resolution");
            textarea.value = value;
            textarea.readOnly = unavailable || pending;
            textarea.addEventListener("input", () => this.onEdit(conflict.id, textarea.value));
            const controls = document.createElement("div");
            controls.className = "notes-conflict-actions";
            const apply = document.createElement("button");
            apply.type = "button";
            apply.className = "notes-button";
            apply.textContent = "Apply";
            apply.disabled = unavailable || pending;
            apply.addEventListener("click", () => { if (!pending && !apply.disabled) choose("edited", textarea.value); });
            const cancel = document.createElement("button");
            cancel.type = "button";
            cancel.className = "notes-button";
            cancel.textContent = "Cancel";
            cancel.addEventListener("click", () => {
                if (!pending) { this.onEdit(conflict.id, undefined); editor.remove(); editing = false; actions.hidden = false; }
            });
            controls.append(apply, cancel);
            editor.append(textarea, controls);
            box.append(editor);
            if (focus) textarea.focus();
        };
        button("Edit", unavailable, () => {
            if (editing) return;
            this.onEdit(conflict.id, conflict.mine);
            edit(conflict.mine, true);
        });
        if (this.box.editDraft !== undefined) edit(this.box.editDraft, false);
        const wrapper = document.createElement("div");
        wrapper.className = "notes-conflict-wrapper";
        wrapper.append(box);
        return wrapper;
    }

    override ignoreEvent(): boolean { return true; }
}

export function createConflictBoxes(onChoose: Choose, onEdit: (id: number, text: string | undefined) => void = () => {}): ConflictBoxes {
    const setBoxes = StateEffect.define<readonly ConflictBox[]>();
    const decorations = (boxes: readonly ConflictBox[], state: EditorState): DecorationSet => Decoration.set(
        boxes.flatMap(box => [
            Decoration.line({ class: "notes-conflict-line" }).range(state.doc.lineAt(box.anchor).from),
            Decoration.widget({ widget: new BoxWidget(box, onChoose, onEdit), block: true, side: 1 }).range(box.anchor),
        ]),
        true,
    );
    const field = StateField.define<ConflictDecorations>({
        create: () => ({ decorations: Decoration.none, spans: RangeSet.empty }),
        update(value, transaction) {
            let next: ConflictDecorations = {
                decorations: value.decorations.map(transaction.changes),
                spans: value.spans.map(transaction.changes),
            };
            for (const effect of transaction.effects) {
                if (!effect.is(setBoxes)) continue;
                const spans = effect.value.flatMap(box => box.from !== undefined && box.to !== undefined && box.from < box.to
                    ? [conflictSpan.range(box.from, box.to)] : []);
                next = { decorations: decorations(effect.value, transaction.state), spans: RangeSet.of(spans, true) };
            }
            return next;
        },
        provide: state => EditorView.decorations.from(state, value => value.decorations),
    });
    return {
        extension: [field, EditorView.baseTheme({
            ".notes-conflict-line": { borderLeft: "calc(var(--vera-space) * 0.75) solid var(--vera-focus)" },
            ".notes-conflict-wrapper": { padding: "calc(var(--vera-space) * 1.5) 0" },
            ".notes-conflict-box": { border: "thin solid var(--vera-focus)", borderRadius: "var(--vera-radius)", padding: "calc(var(--vera-space) * 3)", whiteSpace: "normal" },
            ".notes-conflict-header": { fontWeight: "500", marginBottom: "calc(var(--vera-space) * 2.5)" },
            ".notes-conflict-row": { display: "grid", gridTemplateColumns: "minmax(0, calc(var(--vera-space) * 19)) minmax(0, 1fr)", gap: "calc(var(--vera-space) * 2)", margin: "calc(var(--vera-space) * 1.5) 0" },
            ".notes-conflict-label": { color: "var(--vera-text-muted)" },
            ".notes-conflict-text": { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
            ".notes-conflict-added": { color: "var(--vera-diff-added)", fontWeight: "500" },
            ".notes-conflict-actions": { display: "flex", flexWrap: "wrap", gap: "calc(var(--vera-space) * 2)", marginTop: "calc(var(--vera-space) * 2.5)" },
            ".notes-conflict-actions[hidden]": { display: "none" },
            ".notes-conflict-editor textarea": { boxSizing: "border-box", width: "100%", minHeight: "calc(var(--vera-row-height) * 3)", color: "var(--vera-text)", backgroundColor: "var(--vera-surface-input)", border: "thin solid var(--vera-border-input)", borderRadius: "var(--vera-radius)", font: "inherit" },
            ".notes-conflict-editor textarea:focus-visible": { outline: "thin solid var(--vera-focus)", outlineOffset: "calc(var(--vera-space) / 2)" },
        })],
        update(view, boxes) { view.dispatch({ effects: setBoxes.of(boxes) }); },
        intersects(view, from, to) {
            let found = false;
            const current = view.state.field(field);
            current.decorations.between(from, to, (_from, _to, decoration) => {
                if (decoration.spec.widget instanceof BoxWidget) found = true;
            });
            if (!found) current.spans.between(from, to, () => { found = true; });
            return found;
        },
    };
}
