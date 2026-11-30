import { syntaxTree } from "@codemirror/language";
import { EditorState, StateEffect, StateField, type Extension, type Range, type RangeSet } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { blockCandidates, updateBlockCandidates, type BlockCandidate } from "./block-candidates";
import { previewTheme } from "./theme";
import { calloutHeader, wikiDisplays } from "./inline-markup";
import { imageFailures } from "./image-failures";
import { imageSize, SizedImage, type ImageResolver } from "./image-size";
import { tableBlocks, tableNavigation } from "./table-block";
import { tableInput } from "./table-input";
import { tableSource } from "./table-state";
import { tableTheme } from "./table-theme";
import { tableUpdates } from "./table-widget";

export interface FenceWidgetContext {
    language: string;
    source: string;
    replace: (source: string) => void;
}

export type FenceWidget = (context: FenceWidgetContext) => HTMLElement;
export type EmbedResolver = (target: string) => HTMLElement | null;
export type { ImageResolver } from "./image-size";
export interface ImageEmbed { src: string; alt: string }
export type ImageEmbedResolver = (target: string) => ImageEmbed | null;

export interface PreviewOptions {
    widgets?: Readonly<Record<string, FenceWidget>>;
    resolveEmbed?: EmbedResolver;
    imageResolver?: ImageResolver;
    resolveImageEmbed?: ImageEmbedResolver;
    imageVersion?: () => number;
    keepSource?: (from: number, to: number) => boolean;
}

const refreshImages = StateEffect.define<void>();

export function refreshImageSources(view: EditorView): void {
    view.dispatch({ effects: refreshImages.of() });
}

const hidden = Decoration.replace({});
const mark = (name: string) => Decoration.mark({ class: `cm-note-${name}` });
const lineStyle = (name: string) => Decoration.line({ class: `cm-note-${name}` });

function unescapeMarkdown(value: string): string {
    return value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1");
}

function imageDestination(value: string): string {
    return unescapeMarkdown(value.startsWith("<") && value.endsWith(">") ? value.slice(1, -1) : value);
}

function imageReferenceLabel(value: string): string {
    return unescapeMarkdown(value).trim().replace(/\s+/g, " ").toLowerCase();
}

function active(state: EditorState, from: number, to: number): boolean {
    return state.selection.ranges.some(range => range.from <= to && range.to >= from);
}

class Checkbox extends WidgetType {
    constructor(readonly pos: number, readonly text: string) { super(); }
    override eq(other: Checkbox): boolean { return this.pos === other.pos && this.text === other.text; }
    toDOM(view: EditorView): HTMLElement {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "cm-note-checkbox";
        button.setAttribute("role", "checkbox");
        button.setAttribute("aria-label", "Toggle task");
        button.setAttribute("aria-checked", String(this.text !== "[ ]"));
        button.setAttribute("aria-pressed", String(this.text !== "[ ]"));
        button.textContent = this.text === "[ ]" ? "" : "✓";
        button.disabled = view.state.readOnly;
        button.addEventListener("mousedown", event => event.preventDefault());
        button.addEventListener("click", () => {
            if (!view.dom.contains(button) || view.state.readOnly || view.state.doc.sliceString(this.pos, this.pos + 3) !== this.text) return;
            view.dispatch({ changes: { from: this.pos, to: this.pos + 3, insert: this.text === "[ ]" ? "[x]" : "[ ]" } });
        });
        return button;
    }
    override ignoreEvent(): boolean { return false; }
}

class CalloutTitle extends WidgetType {
    constructor(readonly title: string) { super(); }
    override eq(other: CalloutTitle): boolean { return this.title === other.title; }
    toDOM(): HTMLElement {
        const title = document.createElement("span");
        title.className = "cm-note-callout-title";
        title.textContent = this.title;
        return title;
    }
}

class InlineEmbed extends WidgetType {
    private readonly contentKey: string;
    constructor(readonly target: string, readonly element: HTMLElement) {
        super();
        this.contentKey = element.outerHTML;
    }
    override eq(other: InlineEmbed): boolean { return this.target === other.target && this.contentKey === other.contentKey; }
    toDOM(): HTMLElement { return this.element; }
}

class BlockEmbed extends WidgetType {
    private readonly contentKey: string;
    constructor(readonly target: string, readonly element: HTMLElement) {
        super();
        this.contentKey = element.outerHTML;
    }
    override eq(other: BlockEmbed): boolean { return this.target === other.target && this.contentKey === other.contentKey; }
    toDOM(view: EditorView): HTMLElement {
        const wrapper = document.createElement("div");
        wrapper.className = "cm-note-block-widget";
        wrapper.append(this.element);
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "cm-note-edit-source";
        edit.textContent = "Edit source";
        edit.addEventListener("click", () => {
            if (!view.dom.contains(wrapper)) return;
            const position = view.posAtDOM(wrapper);
            view.dispatch({ selection: { anchor: position } });
            view.focus();
        });
        wrapper.append(edit);
        return wrapper;
    }
    override ignoreEvent(): boolean { return true; }
}

class Rule extends WidgetType {
    toDOM(): HTMLElement {
        const element = document.createElement("span");
        element.className = "cm-note-rule";
        return element;
    }
}

class Block extends WidgetType {
    constructor(readonly from: number, readonly to: number, readonly source: string, readonly render: (view: EditorView) => HTMLElement) { super(); }
    override eq(other: Block): boolean { return this.from === other.from && this.to === other.to && this.source === other.source && this.render === other.render; }
    toDOM(view: EditorView): HTMLElement {
        const wrapper = document.createElement("div");
        wrapper.className = "cm-note-block-widget";
        wrapper.append(this.render(view));
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "cm-note-edit-source";
        edit.textContent = "Edit source";
        edit.addEventListener("click", () => {
            if (!view.dom.contains(wrapper) || view.state.sliceDoc(this.from, this.to) !== this.source) return;
            view.dispatch({ selection: { anchor: this.from } });
            view.focus();
        });
        wrapper.append(edit);
        return wrapper;
    }
    override ignoreEvent(): boolean { return true; }
}

function blockDecorations(state: EditorState, options: PreviewOptions, candidates: RangeSet<BlockCandidate>, imageVersion: number): DecorationSet {
    const ranges: Range<Decoration>[] = tableBlocks(state, candidates, options.keepSource);
    const doc = state.doc;
    if (options.widgets) {
        const tree = syntaxTree(state);
        const seen = new Set<number>();
        for (const cursor = candidates.iter(); cursor.value; cursor.next()) {
            if (cursor.value.fenceOffset < 0) continue;
            const position = cursor.from + cursor.value.fenceOffset;
            if (position > tree.length) continue;
            let node = tree.resolve(position, 1);
            while (node.name !== "FencedCode" && node.parent) node = node.parent;
            if (node.name !== "FencedCode" || seen.has(node.from)) continue;
            seen.add(node.from);
            const first = doc.lineAt(node.from);
            const last = doc.lineAt(node.to);
            const match = first.text.match(/^\s*(`{3,}|~{3,})\s*([^\s`~]*)/);
            const language = match?.[2] ?? "";
            const renderer = options.widgets[language];
            if (!renderer || active(state, first.from, last.to)) continue;
            const from = first.from;
            const to = last.to;
            const source = state.sliceDoc(from, to);
            const widget = new Block(from, to, source, view => {
                let element: HTMLElement;
                element = renderer({
                    language,
                    source,
                    replace(next) {
                        if (!element || !view.dom.contains(element) || view.state.readOnly || to > view.state.doc.length || view.state.sliceDoc(from, to) !== source) return;
                        view.dispatch({ changes: { from, to, insert: next } });
                    },
                });
                return element;
            });
            ranges.push(Decoration.replace({ widget, block: true }).range(from, to));
        }
    }
    if (options.resolveEmbed || options.resolveImageEmbed) {
        for (const cursor = candidates.iter(); cursor.value; cursor.next()) {
            if (!cursor.value.embed) continue;
            const line = doc.lineAt(cursor.from);
            const match = line.text.match(/^\s*!\[\[((?:\\.|[^\\\]\r\n])+)\]\]\s*\r?$/);
            if (!match?.[1]) continue;
            let node = syntaxTree(state).resolveInner(line.from, 1);
            while (node.parent && node.name !== "FencedCode" && node.name !== "CodeBlock") node = node.parent;
            if (node.name === "FencedCode" || node.name === "CodeBlock") continue;
            if (active(state, line.from, line.to)) continue;
            const target = match[1];
            const size = imageSize(target);
            const resolved = options.resolveImageEmbed?.(size ? target.slice(0, size.from) : target);
            if (resolved) {
                const from = line.from + line.text.indexOf("![[");
                const source = `![[${target}]]`;
                const end = 3 + target.length;
                const widget = new SizedImage(source, from, from - line.from, size ? 3 + size.from : end, end,
                    resolved.src, resolved.alt, imageVersion, size, state.readOnly, true, options.imageResolver);
                ranges.push(Decoration.replace({ widget, block: true }).range(line.from, line.to));
                continue;
            }
            const element = options.resolveEmbed?.(target);
            if (!element) continue;
            const widget = new BlockEmbed(target, element);
            ranges.push(Decoration.replace({ widget, block: true }).range(line.from, line.to));
        }
    }
    return Decoration.set(ranges, true);
}

function inlineDecorations(view: EditorView, options: PreviewOptions, candidates: RangeSet<BlockCandidate>, imageVersion: number): DecorationSet {
    const state = view.state;
    const doc = state.doc;
    const ranges: Range<Decoration>[] = [];
    const push = (from: number, to: number, decoration: Decoration) => {
        if (from <= to) ranges.push(decoration.range(from, to));
    };
    let references: Map<string, string> | undefined;
    const reference = (name: string): string | undefined => {
        if (references === undefined) {
            references = new Map();
            const tree = syntaxTree(state);
            const seen = new Set<number>();
            for (const cursor = candidates.iter(); cursor.value; cursor.next()) {
                if (cursor.value.referenceOffset < 0) continue;
                const position = cursor.from + cursor.value.referenceOffset;
                if (position > tree.length) continue;
                let node = tree.resolve(position, 1);
                while (node.name !== "LinkReference" && node.parent) node = node.parent;
                if (node.name !== "LinkReference" || seen.has(node.from)) continue;
                seen.add(node.from);
                const label = node.getChild("LinkLabel");
                const url = node.getChild("URL");
                if (label === null || url === null) continue;
                const key = imageReferenceLabel(doc.sliceString(label.from + 1, label.to - 1));
                if (!references.has(key)) references.set(key, imageDestination(doc.sliceString(url.from, url.to)));
            }
        }
        return references.get(imageReferenceLabel(name));
    };
    const seen = new Set<string>();
    for (const visible of view.visibleRanges) {
        syntaxTree(state).iterate({
            from: visible.from,
            to: visible.to,
            enter(node) {
                const key = `${node.name}:${node.from}:${node.to}`;
                if (seen.has(key)) return;
                seen.add(key);
                const line = doc.lineAt(node.from);
                const last = doc.lineAt(node.to);
                const selected = active(state, line.from, last.to);
                const marker = (from: number, to: number) => push(from, to, selected ? mark("marker") : hidden);
                if (/^ATXHeading[1-6]$/.test(node.name)) push(line.from, line.from, lineStyle(`h${node.name.slice(-1)}`));
                if (node.name === "HeaderMark" || node.name === "QuoteMark") {
                    const end = doc.sliceString(node.to, Math.min(node.to + 1, line.to)) === " " ? node.to + 1 : node.to;
                    marker(node.from, end);
                }
                const styles: Record<string, [string, number]> = { StrongEmphasis: ["bold", 2], Emphasis: ["italic", 1], Strikethrough: ["strike", 2] };
                const style = styles[node.name];
                if (style) {
                    push(node.from, node.to, mark(style[0]));
                    marker(node.from, node.from + style[1]);
                    marker(node.to - style[1], node.to);
                }
                if (node.name === "InlineCode") {
                    const text = doc.sliceString(node.from, node.to);
                    const ticks = text.match(/^`+/)?.[0].length ?? 1;
                    push(node.from, node.to, mark("inline-code"));
                    marker(node.from, node.from + ticks);
                    marker(node.to - ticks, node.to);
                }
                if (node.name === "Link") {
                    const text = doc.sliceString(node.from, node.to);
                    const match = text.match(/^\[([^\]]+)\]\(([^)]*)\)$/);
                    if (match?.[1]) {
                        const end = node.from + 1 + match[1].length;
                        push(node.from + 1, end, mark("link"));
                        marker(node.from, node.from + 1);
                        marker(end, node.to);
                    }
                }
                if (node.name === "Image") {
                    if (selected) return false;
                    const text = doc.sliceString(node.from, node.to);
                    const match = text.match(/^!\[([^\]]*)\]\(([^\s)]+)(?:\s+[^)]*)?\)$/);
                    const url = node.node.getChild("URL");
                    const marks = node.node.getChildren("LinkMark");
                    const close = marks.find(mark => doc.sliceString(mark.from, mark.to) === "]");
                    if (close && (options.imageResolver || match)) {
                        const rawAlt = doc.sliceString(node.from + 2, close.from);
                        const size = imageSize(rawAlt);
                        const alt = unescapeMarkdown(size ? rawAlt.slice(0, size.from) : rawAlt);
                        const label = node.node.getChild("LinkLabel");
                        const name = label ? doc.sliceString(label.from + 1, label.to - 1) : "";
                        const src = url ? imageDestination(doc.sliceString(url.from, url.to)) : reference(name || unescapeMarkdown(rawAlt));
                        if (src !== undefined) {
                            const end = close.from - node.from;
                            const widget = new SizedImage(text, node.from, 0, size ? 2 + size.from : end, end,
                                src, alt, imageVersion, size, state.readOnly, false, options.imageResolver);
                            push(node.from, node.to, Decoration.replace({ widget }));
                        }
                    }
                    return false;
                }
                if (node.name === "HorizontalRule") {
                    if (!selected) push(node.from, node.to, Decoration.replace({ widget: new Rule() }));
                }
                if (node.name === "Blockquote" || node.name === "FencedCode" || node.name === "Table") {
                    let depth = 1;
                    if (node.name === "Blockquote") {
                        for (let parent = node.node.parent; parent && depth < 3; parent = parent.parent) {
                            if (parent.name === "Blockquote") depth++;
                        }
                    }
                    const quote = depth >= 3 ? "quote cm-note-quote-depth-2 cm-note-quote-depth-3" : depth === 2 ? "quote cm-note-quote-depth-2" : "quote";
                    let tone = node.name === "Blockquote" ? calloutHeader(line.text)?.tone : undefined;
                    const start = Math.max(line.number, doc.lineAt(visible.from).number);
                    const end = Math.min(last.number, doc.lineAt(visible.to).number);
                    for (let n = start; n <= end; n++) {
                        const current = doc.line(n);
                        const header = node.name === "Blockquote" ? calloutHeader(current.text) : null;
                        if (header) tone = header.tone;
                        const className = node.name === "Blockquote" ? (tone ? `callout cm-note-callout-${tone}` : quote) : node.name === "FencedCode" ? "code-block" : "table";
                        push(current.from, current.from, lineStyle(className));
                        if (!header) continue;
                        const markerFrom = current.from + header.markerFrom;
                        const titleFrom = current.from + header.titleFrom;
                        const titleTo = current.from + header.titleTo;
                        if (titleFrom < titleTo) push(titleFrom, titleTo, mark("callout-title"));
                        if (active(state, current.from, current.to)) continue;
                        if (titleFrom < titleTo) {
                            push(markerFrom, titleFrom, hidden);
                        } else {
                            const title = header.kind[0]!.toUpperCase() + header.kind.slice(1);
                            push(markerFrom, current.to, Decoration.replace({ widget: new CalloutTitle(title) }));
                        }
                    }
                }
                if (node.name === "CodeMark" && node.node.parent?.name === "FencedCode" && !selected) {
                    const parent = node.node.parent;
                    if (!active(state, doc.lineAt(parent.from).from, doc.lineAt(parent.to).to)) push(line.from, line.to, hidden);
                }
                if (node.name === "ListMark") push(node.from, node.to, mark("bullet"));
                if (node.name === "ListItem") {
                    const task = line.text.match(/^\s*(?:[-+*]|\d+[.)])\s+\[([ xX])\]/);
                    if (task) {
                        const pos = line.from + task[0].length - 3;
                        const text = doc.sliceString(pos, pos + 3);
                        if (!active(state, pos, pos + 3)) push(pos, pos + 3, Decoration.replace({ widget: new Checkbox(pos, text) }));
                    }
                }
            },
        });
        const first = doc.lineAt(visible.from).number;
        const last = doc.lineAt(visible.to).number;
        for (let n = first; n <= last; n++) {
            const line = doc.line(n);
            for (const link of wikiDisplays(line.text)) {
                const from = line.from + link.from;
                let parent = syntaxTree(state).resolveInner(from, 1);
                while (parent.parent && parent.name !== "FencedCode" && parent.name !== "CodeBlock" && parent.name !== "InlineCode" && !(parent.name === "Link" && parent.from < from)) parent = parent.parent;
                if (parent.name === "FencedCode" || parent.name === "CodeBlock" || parent.name === "InlineCode" || parent.name === "Link") continue;
                const labelFrom = line.from + link.labelFrom;
                const labelTo = line.from + link.labelTo;
                if (labelFrom < labelTo) push(labelFrom, labelTo, mark("link cm-note-wiki"));
                if (!active(state, line.from, line.to)) {
                    push(from, labelFrom, hidden);
                    push(labelTo, line.from + link.to, hidden);
                    for (const escape of link.escapes) push(line.from + escape, line.from + escape + 1, hidden);
                }
            }
            if ((options.resolveEmbed || options.resolveImageEmbed) && !active(state, line.from, line.to)
                && !/^\s*!\[\[(?:\\.|[^\\\]\r\n])+\]\]\s*\r?$/.test(line.text)) {
                for (const embed of line.text.matchAll(/!\[\[((?:\\.|[^\\\]\r\n])+)\]\]/g)) {
                    if (!embed[1]) continue;
                    const from = line.from + embed.index;
                    let parent = syntaxTree(state).resolveInner(from, 1);
                    while (parent.parent && parent.name !== "FencedCode" && parent.name !== "CodeBlock" && parent.name !== "InlineCode") parent = parent.parent;
                    if (parent.name === "FencedCode" || parent.name === "CodeBlock" || parent.name === "InlineCode") continue;
                    const size = imageSize(embed[1]);
                    const resolved = options.resolveImageEmbed?.(size ? embed[1].slice(0, size.from) : embed[1]);
                    if (resolved) {
                        const end = 3 + embed[1].length;
                        const widget = new SizedImage(embed[0], from, 0, size ? 3 + size.from : end, end,
                            resolved.src, resolved.alt, imageVersion, size, state.readOnly, false, options.imageResolver);
                        push(from, from + embed[0].length, Decoration.replace({ widget }));
                    } else {
                        const element = options.resolveEmbed?.(embed[1]);
                        if (element) push(from, from + embed[0].length, Decoration.replace({ widget: new InlineEmbed(embed[1], element) }));
                    }
                }
            }
            const match = line.text.match(/(?:^|\s)(\^[A-Za-z0-9-]+)(?=\s*\r?$)/);
            if (match?.[1]) {
                const from = line.from + match.index! + match[0].length - match[1].length;
                const treeNode = syntaxTree(state).resolveInner(from, 1);
                let parent = treeNode;
                while (parent.parent && parent.name !== "FencedCode" && parent.name !== "InlineCode") parent = parent.parent;
                if (parent.name !== "FencedCode" && parent.name !== "InlineCode") push(from, from + match[1].length, mark("id"));
            }
        }
    }
    return Decoration.set(ranges, true);
}

export function livePreview(options: PreviewOptions = {}): Extension {
    const imageGeneration = StateField.define<number>({
        create: () => 0,
        update: (value, transaction) => transaction.effects.some(effect => effect.is(refreshImages)) ? value + 1 : value,
    });
    const version = (state: EditorState) => options.imageVersion?.() ?? state.field(imageGeneration);
    const candidates = StateField.define<RangeSet<BlockCandidate>>({
        create: state => blockCandidates(state.doc),
        update: updateBlockCandidates,
    });
    const blocks = StateField.define<DecorationSet>({
        create: state => blockDecorations(state, options, state.field(candidates), version(state)),
        update(value, transaction) {
            return transaction.docChanged || transaction.selection || transaction.startState.readOnly !== transaction.state.readOnly || transaction.effects.some(effect => effect.is(refreshImages))
                || syntaxTree(transaction.startState) !== syntaxTree(transaction.state)
                ? blockDecorations(transaction.state, options, transaction.state.field(candidates), version(transaction.state))
                : value;
        },
        provide: field => EditorView.decorations.from(field),
    });
    const inline = ViewPlugin.fromClass(class {
        decorations: DecorationSet;
        constructor(view: EditorView) { this.decorations = inlineDecorations(view, options, view.state.field(candidates), version(view.state)); }
        update(update: ViewUpdate): void {
            if (update.docChanged || update.selectionSet || update.viewportChanged || update.startState.readOnly !== update.state.readOnly || update.transactions.some(transaction => transaction.effects.some(effect => effect.is(refreshImages))) || syntaxTree(update.startState) !== syntaxTree(update.state)) {
                this.decorations = inlineDecorations(update.view, options, update.state.field(candidates), version(update.state));
            }
        }
    }, { decorations: value => value.decorations });
    return [imageFailures, imageGeneration, tableSource, tableInput(options.keepSource), tableUpdates, candidates, blocks, inline, tableNavigation(options.keepSource), tableTheme, previewTheme];
}
