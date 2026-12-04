import { syntaxTree } from "@codemirror/language";
import type { EditorState, Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { wikiDisplays } from "./inline-markup";
import { keptSource, previewStale } from "./keep-source";

const label = Decoration.mark({ class: "cm-md-link cm-md-wiki" });
const blockId = Decoration.mark({ class: "cm-md-block-id" });
const hidden = Decoration.replace({});

function selected(state: EditorState, from: number, to: number): boolean {
    return state.selection.ranges.some(range => range.from <= to && range.to >= from) || keptSource(state, from, to);
}

function inside(state: EditorState, at: number, names: readonly string[]): boolean {
    for (let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) {
        if (names.includes(node.name) && !(node.name === "Link" && node.from >= at)) return true;
    }
    return false;
}

function build(view: EditorView): DecorationSet {
    const state = view.state;
    const doc = state.doc;
    const ranges: Range<Decoration>[] = [];
    let previous = 0;
    for (const visible of view.visibleRanges) {
        const first = Math.max(doc.lineAt(visible.from).number, previous + 1);
        const last = doc.lineAt(visible.to).number;
        for (let n = first; n <= last; n++) {
            const line = doc.line(n);
            const active = selected(state, line.from, line.to);
            for (const link of wikiDisplays(line.text)) {
                const from = line.from + link.from;
                if (inside(state, from, ["FencedCode", "CodeBlock", "InlineCode", "Link"])) continue;
                const labelFrom = line.from + link.labelFrom;
                const labelTo = line.from + link.labelTo;
                if (!active) ranges.push(hidden.range(from, labelFrom));
                if (labelFrom < labelTo) ranges.push(label.range(labelFrom, labelTo));
                if (!active) {
                    for (const escape of link.escapes) ranges.push(hidden.range(line.from + escape, line.from + escape + 1));
                    ranges.push(hidden.range(labelTo, line.from + link.to));
                }
            }
            const match = line.text.match(/(?:^|\s)(\^[A-Za-z0-9-]+)(?=\s*\r?$)/);
            if (match?.[1]) {
                const from = line.from + match.index! + match[0].length - match[1].length;
                if (!inside(state, from, ["FencedCode", "InlineCode"])) ranges.push(blockId.range(from, from + match[1].length));
            }
            previous = n;
        }
    }
    return Decoration.set(ranges, true);
}

// [[Note]], [[Note|label]] and [[Note#^id]] links show only their label away from the cursor; ^id block ids are tagged.
export const wikiLinks = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(update: ViewUpdate): void {
        if (update.viewportChanged || update.transactions.some(previewStale)) this.decorations = build(update.view);
    }
}, { decorations: value => value.decorations });
