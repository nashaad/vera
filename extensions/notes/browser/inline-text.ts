import { GFM, parser } from "@lezer/markdown";
import { decodeTablePipes, encodeTablePipes } from "@corvines/markdown-editor/table";
import { wikiDisplays } from "@corvines/markdown-editor";

const markdownParser = parser.configure(GFM);
type SyntaxNode = ReturnType<typeof parser.parse>["topNode"];
const punctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

function noteEnd(source: string, from: number): number {
    if (!source.startsWith("[[", from)) return -1;
    for (let i = from + 2; i < source.length; i++) {
        if (source[i] === "\\" && i + 1 < source.length) { i++; continue; }
        if (source.startsWith("]]", i)) return i > from + 2 ? i + 2 : -1;
        if (source[i] === "\n" || source[i] === "\r") return -1;
    }
    return -1;
}

export function renderTableInline(parent: HTMLElement, source: string, docOffset: number, tableCell = false): void {
    const markdown = tableCell ? decodeTablePipes(source) : source;
    const offsets = new Map<number, number>();
    const displays = new Map([...wikiDisplays(markdown)].map(display => [display.from, display]));
    if (tableCell) {
        let decodedOffset = 0;
        let sourceOffset = 0;
        for (const display of displays.values()) {
            sourceOffset += encodeTablePipes(markdown.slice(decodedOffset, display.from)).length;
            offsets.set(display.from, sourceOffset);
            decodedOffset = display.from;
        }
    }
    const initial = markdownParser.parse(markdown);
    const notes = new Map<number, number>();
    let masked = markdown.split("");
    for (let i = 0; i < markdown.length; i++) {
        if (markdown[i] === "\\" && i + 1 < markdown.length && punctuation.test(markdown[i + 1]!)) { i++; continue; }
        const end = noteEnd(markdown, i);
        if (end < 0 || !displays.has(i)) continue;
        let node: SyntaxNode | null = initial.resolveInner(i, 1);
        let blocked = false;
        while (node) {
            if (node.name === "InlineCode" || node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "Link" || node.name === "Image") blocked = true;
            node = node.parent;
        }
        if (blocked) continue;
        notes.set(i, end);
        for (let j = i; j < end; j++) masked[j] = "x";
        i = end - 1;
    }
    const tree = markdownParser.parse(masked.join(""));
    const appendText = (target: HTMLElement, from: number, to: number, unescape: boolean) => {
        let text = "";
        const flush = () => { if (text) { target.append(document.createTextNode(text)); text = ""; } };
        for (let i = from; i < to; i++) {
            const end = notes.get(i);
            if (end !== undefined && end <= to) {
                flush();
                const span = document.createElement("span");
                span.className = "cm-note-link";
                span.dataset.noteFrom = String(docOffset + (offsets.get(i) ?? i));
                const display = displays.get(i);
                if (display) {
                    const hidden = new Set(display.escapes);
                    let label = "";
                    for (let index = display.labelFrom; index < display.labelTo; index++) {
                        if (!hidden.has(index)) label += markdown[index];
                    }
                    span.textContent = label;
                } else span.textContent = markdown.slice(i, end);
                target.append(span);
                i = end - 1;
            } else if (markdown[i] === "\\" && i + 1 < to && unescape && punctuation.test(markdown[i + 1]!)) {
                text += markdown[++i];
            } else {
                text += markdown[i];
            }
        }
        flush();
    };
    const render = (target: HTMLElement, node: SyntaxNode, from: number, to: number) => {
        let pos = from;
        for (let child = node.firstChild; child; child = child.nextSibling) {
            if (child.from < from || child.to > to) continue;
            appendText(target, pos, child.from, true);
            const classes: Record<string, string> = { StrongEmphasis: "bold", Emphasis: "italic", Strikethrough: "strike", InlineCode: "inline-code", Link: "link" };
            const style = classes[child.name];
            if (style && child.name === "Link" && !child.getChild("URL")) {
                appendText(target, child.from, child.to, true);
            } else if (style) {
                const span = document.createElement("span");
                span.className = `cm-note-${style}`;
                if (child.name === "InlineCode") {
                    const marks = child.getChildren("CodeMark");
                    if (marks.length >= 2) appendText(span, marks[0]!.to, marks[marks.length - 1]!.from, false);
                } else if (child.name === "Link") {
                    const marks = child.getChildren("LinkMark");
                    if (marks.length >= 2) render(span, child, marks[0]!.to, marks[1]!.from);
                } else {
                    const marks = child.getChildren(child.name === "Strikethrough" ? "StrikethroughMark" : "EmphasisMark");
                    if (marks.length >= 2) render(span, child, marks[0]!.to, marks[marks.length - 1]!.from);
                }
                target.append(span);
            } else if (child.name === "Paragraph" || child.name === "Document") {
                render(target, child, child.from, child.to);
            } else {
                appendText(target, child.from, child.to, true);
            }
            pos = child.to;
        }
        appendText(target, pos, to, true);
    };
    render(parent, tree.topNode, 0, markdown.length);
}
