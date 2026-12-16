import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
    EditorView,
    keymap,
    highlightActiveLine,
    drawSelection,
    rectangularSelection,
    crosshairCursor,
} from "@codemirror/view";
import {
    defaultKeymap,
    history,
    historyKeymap,
    indentWithTab,
} from "@codemirror/commands";
import { searchKeymap } from "@codemirror/search";
import {
    syntaxHighlighting,
    HighlightStyle,
    indentOnInput,
    bracketMatching,
} from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { autocompletion, type CompletionSource } from "@codemirror/autocomplete";
import type { MarkdownConfig } from "@lezer/markdown";
import { markdownDecorations, markdownInteractions } from "./markdown-decorations";
import { assetDropHandler, type AssetHost } from "./assets";
import { imagePreview } from "./images";
import { fenceAutoClose } from "./fences";
import { wikiFollow, type WikiFollowOptions } from "./wiki-follow";
import { wikiLinks } from "./wiki-links";

export interface MarkdownEditorOptions {
    value: string;
    onChange?: (markdown: string) => void;
    // Syntax the host's renderer supports beyond CommonMark and GFM.
    flavour?: MarkdownConfig[];
    // Where dropped and pasted files go, and how a stored ref becomes a displayable URL.
    assets?: AssetHost;
    // Completion source for linking to other documents.
    links?: CompletionSource;
    // Called when a rendered [[link]] is clicked outside the cursor. Without it, clicks place the cursor as usual.
    onFollowLink?: (target: string, options: WikiFollowOptions) => void;
    // Appended last, so it can override the defaults. Replace later with setExtensions.
    extensions?: Extension[];
    readOnly?: boolean;
    // Start in source mode (all markers visible). Mod-Alt-s toggles it at runtime.
    sourceMode?: boolean;
    onSourceModeChange?: (sourceMode: boolean) => void;
    autoFocus?: boolean;
    className?: string;
}

export interface MarkdownEditorHandle {
    readonly view: EditorView;
    getValue(): string;
    // Replaces the whole document without calling onChange.
    setValue(value: string): void;
    setReadOnly(readOnly: boolean): void;
    getSourceMode(): boolean;
    setSourceMode(sourceMode: boolean): void;
    setExtensions(extensions: Extension[]): void;
    focus(): void;
    destroy(): void;
}

// textDecoration "none" on headings overrides the underline defaultHighlightStyle puts on t.heading.
const mdHighlight = HighlightStyle.define([
    // Heading content. fontSize is what makes headings visually big; the
    // line-decoration class is theme polish on top, not the size source.
    { tag: t.heading1, fontWeight: "700", fontSize: "1.875rem", lineHeight: "1.25", textDecoration: "none" },
    { tag: t.heading2, fontWeight: "700", fontSize: "1.5rem", lineHeight: "1.3", textDecoration: "none" },
    { tag: t.heading3, fontWeight: "600", fontSize: "1.25rem", lineHeight: "1.35", textDecoration: "none" },
    { tag: t.heading4, fontWeight: "600", fontSize: "1.125rem", textDecoration: "none" },
    { tag: t.heading5, fontWeight: "600", fontSize: "1rem", textDecoration: "none" },
    { tag: t.heading6, fontWeight: "600", fontSize: "0.95rem", color: "color-mix(in srgb, var(--color-base-content) 75%, transparent)", textDecoration: "none" },
    { tag: t.strong, fontWeight: "700", textDecoration: "none" },
    { tag: t.emphasis, fontStyle: "italic", textDecoration: "none" },
    { tag: t.strikethrough, textDecoration: "line-through" },
    { tag: t.link, color: "var(--color-primary)" },
    { tag: t.url, color: "color-mix(in srgb, var(--color-primary) 70%, transparent)" },
    { tag: t.monospace, fontFamily: "Berkeley Mono, JetBrains Mono, ui-monospace, monospace" },
    // Markers (`# `, `**`, `__`, `>`, list bullets, fence ticks). Faint
    // gray so they read as syntax but don't fight the content for attention.
    { tag: [t.processingInstruction, t.meta], color: "color-mix(in srgb, var(--color-base-content) 40%, transparent)" },
    { tag: t.contentSeparator, color: "color-mix(in srgb, var(--color-base-content) 25%, transparent)" },
    { tag: t.comment, color: "color-mix(in srgb, var(--color-base-content) 55%, transparent)", fontStyle: "italic" },
    { tag: t.keyword, color: "var(--color-secondary)" },
    { tag: t.atom, color: "var(--color-accent)" },
    { tag: t.number, color: "var(--color-warning)" },
    { tag: t.variableName, color: "var(--color-info)" },
    { tag: t.typeName, color: "var(--color-accent)" },
    { tag: t.tagName, color: "var(--color-secondary)" },
    { tag: t.attributeName, color: "var(--color-info)" },
    { tag: t.propertyName, color: "var(--color-info)" },
]);

// Cap the editor height so long content doesn't push the dialog footer
// or the issue page layout off-screen. Internal scroller takes over.
const baseTheme = EditorView.theme(
    {
        "&": { height: "100%" },
        "&.cm-focused": { outline: "none" },
        ".cm-content": { minHeight: "120px" },
        ".cm-scroller": { overflow: "auto" },
    },
    { dark: true },
);

function readOnlyExtension(readOnly: boolean) {
    return [
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
    ];
}

// Source mode drops only this layer: marker hiding, block styling and widgets.
function previewExtension(opts: Pick<BuildOpts, "assets">) {
    return [
        markdownDecorations,
        markdownInteractions,
        wikiLinks,
        ...(opts.assets ? [imagePreview(opts.assets)] : []),
    ];
}

interface BuildOpts {
    readOnly: boolean;
    sourceMode: boolean;
    flavour?: MarkdownConfig[];
    assets?: AssetHost;
    links?: CompletionSource;
    follow?: Extension;
}

function buildExtensions(opts: BuildOpts, readOnlyCompartment: Compartment, previewCompartment: Compartment) {
    return [
        history(),
        drawSelection(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        indentOnInput(),
        bracketMatching(),
        syntaxHighlighting(mdHighlight),
        markdown({
            base: markdownLanguage,
            codeLanguages: languages,
            addKeymap: true,
            extensions: opts.flavour ?? [],
        }),
        // Outside the preview compartment: auto-closing a fence is an editing
        // convenience, not live-preview chrome, so source mode keeps it.
        fenceAutoClose,
        previewCompartment.of(opts.sourceMode ? [] : previewExtension(opts)),
        ...(opts.assets && !opts.readOnly ? [assetDropHandler(opts.assets)] : []),
        ...(opts.links ? [autocompletion({ override: [opts.links] })] : []),
        ...(opts.follow ? [opts.follow] : []),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
            spellcheck: "true",
            autocorrect: "on",
            autocapitalize: "sentences",
        }),
        baseTheme,
        readOnlyCompartment.of(readOnlyExtension(opts.readOnly)),
    ];
}

export function mountMarkdownEditor(parent: HTMLElement, options: MarkdownEditorOptions): MarkdownEditorHandle {
    const readOnlyCompartment = new Compartment();
    const previewCompartment = new Compartment();
    const hostCompartment = new Compartment();
    const opts: BuildOpts = {
        readOnly: options.readOnly ?? false,
        sourceMode: options.sourceMode ?? false,
        flavour: options.flavour,
        assets: options.assets,
        links: options.links,
        follow: options.onFollowLink
            ? wikiFollow((target, follow) => options.onFollowLink?.(target, follow))
            : undefined,
    };
    let silent = false;
    const setPreview = (view: EditorView, sourceMode: boolean) => {
        opts.sourceMode = sourceMode;
        view.dispatch({ effects: previewCompartment.reconfigure(sourceMode ? [] : previewExtension(opts)) });
    };
    const toggleKey = keymap.of([{
        key: "Mod-Alt-s",
        run: (target) => {
            setPreview(target, !opts.sourceMode);
            options.onSourceModeChange?.(opts.sourceMode);
            return true;
        },
    }]);
    const updateListener = EditorView.updateListener.of((update) => {
        if (update.docChanged && !silent) options.onChange?.(update.state.doc.toString());
    });
    const view = new EditorView({
        parent,
        state: EditorState.create({
            doc: options.value,
            extensions: [
                toggleKey,
                ...buildExtensions(opts, readOnlyCompartment, previewCompartment),
                hostCompartment.of(options.extensions ?? []),
                updateListener,
            ],
        }),
    });
    const classes = ["md-editor", ...(options.className?.split(/\s+/).filter(Boolean) ?? [])];
    parent.classList.add(...classes);
    if (options.autoFocus) view.focus();
    return {
        view,
        getValue: () => view.state.doc.toString(),
        setValue(value) {
            if (value === view.state.doc.toString()) return;
            silent = true;
            try {
                view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
            } finally {
                silent = false;
            }
        },
        setReadOnly(readOnly) {
            opts.readOnly = readOnly;
            view.dispatch({ effects: readOnlyCompartment.reconfigure(readOnlyExtension(readOnly)) });
        },
        getSourceMode: () => opts.sourceMode,
        setSourceMode(sourceMode) {
            if (sourceMode !== opts.sourceMode) setPreview(view, sourceMode);
        },
        setExtensions(extensions) {
            view.dispatch({ effects: hostCompartment.reconfigure(extensions) });
        },
        focus: () => view.focus(),
        destroy() {
            view.destroy();
            parent.classList.remove(...classes);
        },
    };
}
