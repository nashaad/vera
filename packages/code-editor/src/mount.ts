import { Compartment, EditorSelection, EditorState, Transaction, type Range } from "@codemirror/state";
import {
    Decoration,
    EditorView,
    ViewPlugin,
    type DecorationSet,
    type ViewUpdate,
    crosshairCursor,
    drawSelection,
    highlightActiveLine,
    highlightActiveLineGutter,
    keymap,
    lineNumbers,
    rectangularSelection,
} from "@codemirror/view";
import {
    defaultKeymap,
    history,
    historyKeymap,
    indentWithTab,
} from "@codemirror/commands";
import { search, searchKeymap, openSearchPanel } from "@codemirror/search";
import {
    LanguageDescription,
    bracketMatching,
    foldGutter,
    foldKeymap,
    indentOnInput,
    indentUnit,
    syntaxHighlighting,
    HighlightStyle,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { tags as t } from "@lezer/highlight";

export type TabSize = 2 | 4 | 8;

export interface CodeEditorOptions {
    wordWrap: boolean;
    tabSize: TabSize;
}

export interface CodeEditorMountOptions extends CodeEditorOptions {
    path: string;
    text: string;
    onChange?: (text: string) => void;
    onFocus?: () => void;
    onBlur?: () => void;
}

export interface CodeEditorHandle {
    setText(text: string): void;
    setOptions(options: Partial<CodeEditorOptions>): void;
    openFind(): void;
    scrollToLine(line: number): void;
    focus(): void;
    destroy(): void;
}

// Colours come from the desktop theme variables. The light-dark() fallbacks
// keep the editor readable when it is mounted outside the desktop shell.
const syntaxColour = (token: string, dark: string, light: string) =>
    `var(--vera-syntax-${token}, light-dark(${light}, ${dark}))`;

const codeHighlight = HighlightStyle.define([
    { tag: t.comment, color: syntaxColour("comment", "#7f8593", "#6b7280"), fontStyle: "italic" },
    { tag: [t.keyword, t.modifier, t.operatorKeyword], color: syntaxColour("keyword", "#b79bd8", "#7c3aed") },
    { tag: [t.string, t.regexp, t.special(t.string)], color: syntaxColour("string", "#86c98a", "#15803d") },
    { tag: [t.number, t.bool, t.null, t.atom], color: syntaxColour("number", "#e0bb72", "#b45309") },
    { tag: [t.function(t.variableName), t.function(t.propertyName)], color: syntaxColour("function", "#7fb2e0", "#1d4ed8") },
    { tag: [t.typeName, t.className, t.namespace], color: syntaxColour("type", "#7fd1b9", "#0f766e") },
    { tag: t.propertyName, color: syntaxColour("property", "#7fb2e0", "#1d4ed8") },
    { tag: [t.tagName, t.angleBracket], color: syntaxColour("tag", "#b79bd8", "#7c3aed") },
    { tag: t.invalid, color: "var(--vera-danger, light-dark(#b91c1c, #e08b72))" },
    { tag: [t.punctuation, t.bracket, t.separator], color: "var(--vera-text-muted, light-dark(#6b7280, #9a9aa6))" },
]);

// One line decoration per visible line that starts with indentation. The
// guide is drawn by CSS from the custom properties set here.
const indentGuides = ViewPlugin.fromClass(
    class {
        decorations: DecorationSet;

        constructor(view: EditorView) {
            this.decorations = buildIndentGuides(view);
        }

        update(update: ViewUpdate) {
            if (update.docChanged || update.viewportChanged || update.startState.tabSize !== update.state.tabSize) {
                this.decorations = buildIndentGuides(update.view);
            }
        }
    },
    { decorations: (plugin) => plugin.decorations },
);

function buildIndentGuides(view: EditorView): DecorationSet {
    const tabSize = view.state.tabSize;
    const doc = view.state.doc;
    const ranges: Range<Decoration>[] = [];
    for (const range of view.visibleRanges) {
        let line = doc.lineAt(range.from);
        for (;;) {
            const columns = leadingColumns(line.text, tabSize);
            if (columns >= tabSize) {
                ranges.push(Decoration.line({
                    attributes: {
                        class: "cm-indent-guide",
                        style: `--cm-guide-width: ${columns}ch; --cm-guide-step: ${tabSize}ch`,
                    },
                }).range(line.from));
            }
            if (line.to >= range.to || line.to >= doc.length) break;
            line = doc.lineAt(line.to + 1);
        }
    }
    return Decoration.set(ranges, true);
}

function leadingColumns(text: string, tabSize: number): number {
    let columns = 0;
    for (const ch of text) {
        if (ch === " ") columns += 1;
        else if (ch === "\t") columns += tabSize - (columns % tabSize);
        else break;
    }
    return columns;
}

function fileName(path: string): string {
    return path.split(/[\\/]/).pop() ?? path;
}

// Built once: each EditorView.theme() call adds CSS rules to the document that are never removed.
const editorTheme = EditorView.theme({
    "&": {
        height: "100%",
        backgroundColor: "var(--vera-surface, light-dark(#ffffff, #1e1e24))",
        color: "var(--vera-text, light-dark(#1f2328, #e6e3dd))",
    },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { overflow: "auto", fontFamily: "var(--vera-font-code, ui-monospace, Menlo, monospace)" },
});

export function mountCodeEditor(parent: HTMLElement, options: CodeEditorMountOptions): CodeEditorHandle {
    const languageCompartment = new Compartment();
    const wrapCompartment = new Compartment();
    const tabCompartment = new Compartment();
    let silent = false;
    let destroyed = false;

    const tabExtension = (tabSize: TabSize) => [
        EditorState.tabSize.of(tabSize),
        indentUnit.of(" ".repeat(tabSize)),
    ];

    const updateListener = EditorView.updateListener.of((update) => {
        if (update.docChanged && !silent) options.onChange?.(update.state.doc.toString());
        if (update.focusChanged) {
            if (update.view.hasFocus) options.onFocus?.();
            else options.onBlur?.();
        }
    });

    const view = new EditorView({
        parent,
        state: EditorState.create({
            doc: options.text,
            extensions: [
                lineNumbers(),
                highlightActiveLineGutter(),
                foldGutter(),
                history(),
                drawSelection(),
                EditorState.allowMultipleSelections.of(true),
                rectangularSelection(),
                crosshairCursor(),
                highlightActiveLine(),
                indentOnInput(),
                bracketMatching(),
                closeBrackets(),
                search({ top: true }),
                indentGuides,
                syntaxHighlighting(codeHighlight),
                languageCompartment.of([]),
                tabCompartment.of(tabExtension(options.tabSize)),
                wrapCompartment.of(options.wordWrap ? EditorView.lineWrapping : []),
                keymap.of([
                    ...closeBracketsKeymap,
                    ...defaultKeymap,
                    ...searchKeymap,
                    ...historyKeymap,
                    ...foldKeymap,
                    indentWithTab,
                ]),
                EditorView.contentAttributes.of({
                    spellcheck: "false",
                    autocorrect: "off",
                    autocapitalize: "off",
                }),
                editorTheme,
                updateListener,
            ],
        }),
    });
    parent.classList.add("code-editor");

    const description = LanguageDescription.matchFilename(languages, fileName(options.path));
    if (description) {
        description.load().then(
            (support) => {
                // A destroyed view must not receive a late language.
                if (destroyed) return;
                view.dispatch({ effects: languageCompartment.reconfigure(support) });
            },
            () => {
                // Unknown or failed languages leave the file as plain text.
            },
        );
    }

    return {
        setText(text) {
            if (text === view.state.doc.toString()) return;
            silent = true;
            try {
                // An external replacement stays out of undo history. Earlier typing is mapped through it.
                const head = Math.min(view.state.selection.main.head, text.length);
                view.dispatch({
                    changes: { from: 0, to: view.state.doc.length, insert: text },
                    selection: EditorSelection.cursor(head),
                    annotations: Transaction.addToHistory.of(false),
                });
            } finally {
                silent = false;
            }
        },
        setOptions(next) {
            const effects = [];
            if (next.tabSize !== undefined) effects.push(tabCompartment.reconfigure(tabExtension(next.tabSize)));
            if (next.wordWrap !== undefined) {
                effects.push(wrapCompartment.reconfigure(next.wordWrap ? EditorView.lineWrapping : []));
            }
            if (effects.length > 0) view.dispatch({ effects });
        },
        openFind() {
            openSearchPanel(view);
        },
        scrollToLine(line) {
            if (!Number.isFinite(line)) return;
            const doc = view.state.doc;
            const number = Math.min(Math.max(Math.trunc(line), 1), doc.lines);
            const pos = doc.line(number).from;
            view.dispatch({
                selection: { anchor: pos },
                effects: EditorView.scrollIntoView(pos, { y: "center" }),
            });
        },
        focus() {
            view.focus();
        },
        destroy() {
            destroyed = true;
            view.destroy();
            parent.classList.remove("code-editor");
        },
    };
}
