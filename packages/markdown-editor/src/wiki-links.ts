import { syntaxTree } from "@codemirror/language";
import { Facet, StateEffect, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { wikiDisplays } from "./inline-markup";
import { parseLinkTarget } from "./wiki-target";
import { keptSource, previewStale } from "./keep-source";

const label = Decoration.mark({ class: "cm-md-link cm-md-wiki" });
const blockId = Decoration.mark({ class: "cm-md-block-id" });
const missingLabel = Decoration.mark({ class: "cm-md-link cm-md-wiki cm-md-wiki-missing" });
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

// Answers whether the note a link names exists. Without it no link is marked missing.
export const wikiExists = Facet.define<(target: string) => Promise<boolean>, ((target: string) => Promise<boolean>) | null>({
    combine: values => values[0] ?? null,
});
const answered = StateEffect.define<null>();
const FRESH_MS = 10_000;
const MAX_KNOWN = 500;

function build(view: EditorView, known: Map<string, { exists: boolean; at: number }>, ask: (target: string) => void): DecorationSet {
    const state = view.state;
    const doc = state.doc;
    const ranges: Range<Decoration>[] = [];
    let previous = 0;
    for (const visible of view.visibleRanges) {
        const first = Math.max(doc.lineAt(visible.from).number, previous + 1);
        const last = doc.lineAt(visible.to).number;
        for (let n = first; n <= last; n++) {
            const line = doc.line(n);
            for (const link of wikiDisplays(line.text)) {
                const from = line.from + link.from;
                if (inside(state, from, ["FencedCode", "CodeBlock", "InlineCode", "Link"])) continue;
                const labelFrom = line.from + link.labelFrom;
                const labelTo = line.from + link.labelTo;
                const active = selected(state, from, line.from + link.to);
                if (!active) ranges.push(hidden.range(from, labelFrom));
                const target = line.text.slice(link.from + 2, link.to - 2);
                const parsed = parseLinkTarget(target);
                const answer = parsed?.title ? known.get(target) : undefined;
                if (parsed?.title && (!answer || Date.now() - answer.at > FRESH_MS)) ask(target);
                if (labelFrom < labelTo) ranges.push((answer && !answer.exists ? missingLabel : label).range(labelFrom, labelTo));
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

// [[Note]], [[Note|label]] and [[Note#^id]] links show only their label while the cursor is outside them; ^id block ids are tagged.
export const wikiLinks = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    private readonly known = new Map<string, { exists: boolean; at: number }>();
    private readonly asking = new Set<string>();
    private gone = false;
    constructor(private readonly view: EditorView) { this.decorations = this.draw(); }
    update(update: ViewUpdate): void {
        if (update.viewportChanged || update.transactions.some(previewStale) || update.transactions.some(tr => tr.effects.some(e => e.is(answered)))) {
            this.decorations = this.draw();
        }
    }
    destroy(): void { this.gone = true; }
    private draw(): DecorationSet { return build(this.view, this.known, target => this.ask(target)); }
    private ask(target: string): void {
        const exists = this.view.state.facet(wikiExists);
        if (!exists || this.asking.has(target)) return;
        this.asking.add(target);
        void exists(target).then(found => {
            if (this.known.size >= MAX_KNOWN) this.known.clear();
            const before = this.known.get(target)?.exists;
            this.known.set(target, { exists: found, at: Date.now() });
            // Redraw only when the answer is new or changed, so a fresh answer cannot loop.
            if (!this.gone && before !== found) queueMicrotask(() => { if (!this.gone) this.view.dispatch({ effects: answered.of(null) }); });
        }, () => undefined).finally(() => this.asking.delete(target));
    }
}, { decorations: value => value.decorations });
