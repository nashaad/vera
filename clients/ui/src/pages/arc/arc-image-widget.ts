import { RangeSetBuilder, StateField, type EditorState, type Extension, type Transaction } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { isLiteralText } from "@corvines/markdown-editor";

import { loadBitmap, type ArcImageLoader } from "../../session/arc-image.tsx";

const STORED_IMAGE = /!\[([^\]]*)\]\(arc-image:([^)\s]+)\)/g;
const hidden = Decoration.replace({});

export interface ArcImageLoaderSlot {
    current: ArcImageLoader | null;
}

// The canvas path of the read view: one pixel buffer per image, freed by destroy.
class StoredImageWidget extends WidgetType {
    private readonly live = new WeakMap<HTMLElement, { active: boolean }>();

    constructor(readonly name: string, readonly alt: string, readonly slot: ArcImageLoaderSlot) {
        super();
    }

    override eq(other: StoredImageWidget) {
        return other.name === this.name && other.alt === this.alt && other.slot === this.slot;
    }

    override toDOM() {
        const wrap = document.createElement("div");
        wrap.className = "cm-arc-image";
        const canvas = document.createElement("canvas");
        canvas.className = "arc-image";
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", this.alt);
        canvas.hidden = true;
        const status = document.createElement("span");
        status.className = "arc-meta";
        status.textContent = "Loading image";
        wrap.append(canvas, status);
        const state = { active: true };
        this.live.set(wrap, state);
        const loader = this.slot.current;
        if (!loader) { status.textContent = "Image unavailable"; return wrap; }
        loadBitmap(loader, this.name).then((bitmap) => {
            if (!state.active || !bitmap) {
                bitmap?.close();
                if (state.active) status.textContent = "Image unavailable";
                return;
            }
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
            bitmap.close();
            canvas.hidden = false;
            status.remove();
        }, () => { if (state.active) status.textContent = "Image unavailable"; });
        return wrap;
    }

    override destroy(dom: HTMLElement) {
        const state = this.live.get(dom);
        if (state) state.active = false;
        const canvas = dom.querySelector("canvas");
        if (canvas) { canvas.width = 0; canvas.height = 0; }
    }

    override ignoreEvent() {
        return true;
    }
}

function build(state: EditorState, slot: ArcImageLoaderSlot): DecorationSet {
    const builder = new RangeSetBuilder<Decoration>();
    const doc = state.doc;
    // A line holding the cursor keeps its markdown visible; other lines show the picture instead.
    const cursorLines = new Set<number>();
    for (const range of state.selection.ranges) {
        for (let n = doc.lineAt(range.from).number; n <= doc.lineAt(range.to).number; n++) cursorLines.add(n);
    }
    // One pass over the lines; looking each line up by number is too slow on a long description.
    let from = 0;
    let number = 1;
    for (const lines = doc.iterLines(); !lines.next().done; number++) {
        const text = lines.value;
        if (text.includes("](arc-image:")) {
            const widgets: Decoration[] = [];
            for (const match of text.matchAll(STORED_IMAGE)) {
                const start = from + match.index;
                const end = start + match[0].length;
                // Inside code the reference is text, so it is shown as written.
                if (isLiteralText(state, start, end)) continue;
                if (!cursorLines.has(number)) builder.add(start, end, hidden);
                widgets.push(Decoration.widget({ widget: new StoredImageWidget(match[2]!, match[1]!, slot), block: true, side: 1 }));
            }
            for (const widget of widgets) builder.add(from + text.length, from + text.length, widget);
        }
        from += text.length + 1;
    }
    return builder.finish();
}

// A background parse replaces the tree without a change to the text, so the previews follow the new tree.
function needsRebuild(transaction: Transaction): boolean {
    return transaction.docChanged || transaction.selection !== undefined || syntaxTree(transaction.startState) !== syntaxTree(transaction.state);
}

// Block widgets have to come from a state field.
export function arcImagePreview(slot: ArcImageLoaderSlot): Extension {
    return StateField.define<DecorationSet>({
        create: (state) => build(state, slot),
        update: (value, transaction) => needsRebuild(transaction) ? build(transaction.state, slot) : value,
        provide: (field) => EditorView.decorations.from(field),
    });
}
