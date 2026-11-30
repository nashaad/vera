import { syntaxTree } from "@codemirror/language";
import { type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { highlightTree, tagHighlighter, tags } from "@lezer/highlight";

const highlighter = tagHighlighter([
    { tag: tags.comment, class: "cm-notes-syntax-comment" },
    { tag: [tags.string, tags.inserted], class: "cm-notes-syntax-string" },
    { tag: [tags.number, tags.bool, tags.null, tags.changed], class: "cm-notes-syntax-number" },
    { tag: [tags.keyword, tags.operatorKeyword], class: "cm-notes-syntax-keyword" },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.variableName)], class: "cm-notes-syntax-function" },
    { tag: [tags.typeName, tags.className], class: "cm-notes-syntax-type" },
    { tag: tags.propertyName, class: "cm-notes-syntax-property" },
    { tag: [tags.tagName, tags.deleted], class: "cm-notes-syntax-tag" },
]);

const syntaxTheme = EditorView.baseTheme({
    ".cm-notes-syntax-comment": { color: "var(--notes-syntax-comment, #888)" },
    ".cm-notes-syntax-string": { color: "var(--notes-syntax-string, #777)" },
    ".cm-notes-syntax-number": { color: "var(--notes-syntax-number, #777)" },
    ".cm-notes-syntax-keyword": { color: "var(--notes-syntax-keyword, #777)" },
    ".cm-notes-syntax-function": { color: "var(--notes-syntax-function, #777)" },
    ".cm-notes-syntax-type": { color: "var(--notes-syntax-type, #777)" },
    ".cm-notes-syntax-property": { color: "var(--notes-syntax-property, #777)" },
    ".cm-notes-syntax-tag": { color: "var(--notes-syntax-tag, #777)" },
});

function decorations(view: EditorView): DecorationSet {
    const tree = syntaxTree(view.state);
    const ranges: Range<Decoration>[] = [];
    for (const visible of view.visibleRanges) {
        tree.iterate({
            from: visible.from,
            to: visible.to,
            enter(node) {
                if (node.name !== "FencedCode") return;
                const opening = node.node.firstChild;
                const closing = node.node.lastChild;
                if (opening?.name !== "CodeMark" || closing?.name !== "CodeMark" || opening.from === closing.from) return false;
                const from = Math.max(visible.from, view.state.doc.lineAt(opening.to).to);
                const to = Math.min(visible.to, view.state.doc.lineAt(closing.from).from);
                if (from < to) highlightTree(tree, highlighter, (start, end, className) => {
                    ranges.push(Decoration.mark({ class: className }).range(start, end));
                }, from, to);
                return false;
            },
        });
    }
    return Decoration.set(ranges, true);
}

const fencePlugin = ViewPlugin.fromClass(class {
    tree;
    decorations: DecorationSet;

    constructor(view: EditorView) {
        this.tree = syntaxTree(view.state);
        this.decorations = decorations(view);
    }

    update(update: ViewUpdate): void {
        const tree = syntaxTree(update.state);
        if (update.docChanged || update.viewportChanged || tree !== this.tree) {
            this.tree = tree;
            this.decorations = decorations(update.view);
        }
    }
}, { decorations: plugin => plugin.decorations });

export const codeHighlighting = [syntaxTheme, fencePlugin];
