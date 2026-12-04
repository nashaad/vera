import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { imageFailures } from "./image-failures";
import { imageSize, SizedImage, type ImageResolver } from "./image-size";
import { keptSource, previewStale, refreshPreview } from "./keep-source";

export type { ImageResolver } from "./image-size";
export type EmbedResolver = (target: string) => HTMLElement | null;

export interface ImageEmbed {
    src: string;
    alt: string;
}

export type ImageEmbedResolver = (target: string) => ImageEmbed | null;

export interface EmbedOptions {
    resolveEmbed?: EmbedResolver;
    resolveImageEmbed?: ImageEmbedResolver;
    imageResolver?: ImageResolver;
    imageVersion?: () => number;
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
        wrapper.className = "cm-md-block-widget";
        wrapper.append(this.element);
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "cm-md-edit-source";
        edit.textContent = "Edit source";
        edit.addEventListener("click", () => {
            if (!view.dom.contains(wrapper)) return;
            view.dispatch({ selection: { anchor: view.posAtDOM(wrapper) } });
            view.focus();
        });
        wrapper.append(edit);
        return wrapper;
    }
    override ignoreEvent(): boolean { return true; }
}

const blockLine = /^\s*!\[\[((?:\\.|[^\\\]\r\n])+)\]\]\s*\r?$/;
const inlineEmbed = /!\[\[((?:\\.|[^\\\]\r\n])+)\]\]/g;

function inCode(state: EditorState, at: number, inline: boolean): boolean {
    for (let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) {
        if (node.name === "FencedCode" || node.name === "CodeBlock" || (inline && node.name === "InlineCode")) return true;
    }
    return false;
}

function active(state: EditorState, from: number, to: number): boolean {
    return state.selection.ranges.some(range => range.from <= to && range.to >= from) || keptSource(state, from, to);
}

function build(state: EditorState, options: EmbedOptions, version: number): DecorationSet {
    const ranges: Range<Decoration>[] = [];
    const doc = state.doc;
    for (let n = 1; n <= doc.lines; n++) {
        const line = doc.line(n);
        if (!line.text.includes("![[") || active(state, line.from, line.to)) continue;
        const block = line.text.match(blockLine);
        if (block?.[1]) {
            if (inCode(state, line.from, false)) continue;
            const target = block[1];
            const size = imageSize(target);
            const image = options.resolveImageEmbed?.(size ? target.slice(0, size.from) : target);
            if (image) {
                const offset = line.text.indexOf("![[");
                const end = 3 + target.length;
                const widget = new SizedImage(`![[${target}]]`, line.from + offset, offset, size ? 3 + size.from : end, end,
                    image.src, image.alt, version, size, state.readOnly, true, options.imageResolver);
                ranges.push(Decoration.replace({ widget, block: true }).range(line.from, line.to));
                continue;
            }
            const element = options.resolveEmbed?.(target);
            if (element) ranges.push(Decoration.replace({ widget: new BlockEmbed(target, element), block: true }).range(line.from, line.to));
            continue;
        }
        for (const embed of line.text.matchAll(inlineEmbed)) {
            const target = embed[1];
            if (!target) continue;
            const from = line.from + embed.index;
            if (inCode(state, from, true)) continue;
            const size = imageSize(target);
            const image = options.resolveImageEmbed?.(size ? target.slice(0, size.from) : target);
            if (image) {
                const end = 3 + target.length;
                const widget = new SizedImage(embed[0], from, 0, size ? 3 + size.from : end, end,
                    image.src, image.alt, version, size, state.readOnly, false, options.imageResolver);
                ranges.push(Decoration.replace({ widget }).range(from, from + embed[0].length));
                continue;
            }
            const element = options.resolveEmbed?.(target);
            if (element) ranges.push(Decoration.replace({ widget: new InlineEmbed(target, element) }).range(from, from + embed[0].length));
        }
    }
    return Decoration.set(ranges, true);
}

// ![[Note]] and ![[image.png|300]] embeds, resolved by the host. Images get a resize handle that writes |width.
export function embeds(options: EmbedOptions): Extension {
    const generation = StateField.define<number>({
        create: () => 0,
        update: (value, transaction) => transaction.effects.some(effect => effect.is(refreshPreview)) ? value + 1 : value,
    });
    const version = (state: EditorState) => options.imageVersion?.() ?? state.field(generation);
    const decorations = StateField.define<DecorationSet>({
        create: state => build(state, options, version(state)),
        update: (value, transaction) => previewStale(transaction) || transaction.startState.readOnly !== transaction.state.readOnly
            ? build(transaction.state, options, version(transaction.state))
            : value,
        provide: field => EditorView.decorations.from(field),
    });
    return [imageFailures, generation, decorations];
}
