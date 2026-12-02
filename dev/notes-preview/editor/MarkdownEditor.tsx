import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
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

// Obsidian-style live-preview markdown editor. CodeMirror 6, decorations
// only: the buffer is the markdown source, byte-for-byte. No AST
// serialization on the way back out. See markdown-decorations.ts for the
// view plugin that hides syntax markers when the cursor is off a line.
//
// Nothing here knows where the text lives or where assets go. The host
// supplies storage via value/onChange, syntax via `flavour`, files via
// `assets`, and document linking via `links`.

export type MarkdownEditorHandle = {
  element: HTMLElement | null;
  setContent: (value: string) => void;
  getMarkdown: () => string;
  focus: () => void;
};

type Props = {
  value: string;
  onChange: (markdown: string) => void;
  // Syntax the host's renderer supports beyond CommonMark and GFM.
  flavour?: MarkdownConfig[];
  // Where dropped and pasted files go, and how a stored ref becomes a
  // displayable URL.
  assets?: AssetHost;
  // Completion source for linking to other documents.
  links?: CompletionSource;
  // Anything else the host wants in the editor: extra highlight styles,
  // themes, keymaps. Appended last so it can override the defaults.
  extensions?: Extension[];
  placeholder?: string;
  readOnly?: boolean;
  // Start in source mode (all markers visible). Toggled at runtime with
  // Mod-Alt-s; the host hears about it through onSourceModeChange.
  sourceMode?: boolean;
  onSourceModeChange?: (sourceMode: boolean) => void;
  autoFocus?: boolean;
  className?: string;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
};

// Syntax-highlight tokens for the markdown body itself. Code blocks
// nested under markdown get their own language's highlighting via the
// codeLanguages option below; this style covers the markdown layer.
//
// textDecoration: "none" on heading tags is load-bearing: CodeMirror's
// defaultHighlightStyle puts an underline on t.heading, which leaks
// through unless we override here. We don't apply defaultHighlightStyle
// at all (see buildExtensions) but t.heading is still resolved via the
// markdown grammar's syntax tree, and an explicit "none" beats any
// inherited decoration from prose/tiptap-adjacent CSS.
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

const readOnlyCompartment = new Compartment();

function readOnlyExtension(readOnly: boolean) {
  return [
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
  ];
}

// Live preview lives in a compartment so Mod-Alt-s can drop it without
// rebuilding the editor state. Source mode keeps heading sizes and syntax
// colours; what it drops is marker hiding, block styling, and widgets.
const previewCompartment = new Compartment();

function previewExtension(opts: BuildOpts) {
  return [
    markdownDecorations,
    markdownInteractions,
    ...(opts.assets ? [imagePreview(opts.assets)] : []),
  ];
}

type BuildOpts = {
  readOnly: boolean;
  sourceMode: boolean;
  flavour?: MarkdownConfig[];
  assets?: AssetHost;
  links?: CompletionSource;
  extensions?: Extension[];
};

function buildExtensions(opts: BuildOpts) {
  return [
    history(),
    drawSelection(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    indentOnInput(),
    bracketMatching(),
    // No syntaxHighlighting(defaultHighlightStyle) — its t.heading rule
    // ships an underline that mdHighlight doesn't fully override.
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
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({
      spellcheck: "true",
      autocorrect: "on",
      autocapitalize: "sentences",
    }),
    baseTheme,
    readOnlyCompartment.of(readOnlyExtension(opts.readOnly)),
    ...(opts.extensions ?? []),
  ];
}

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, Props>(
  function MarkdownEditor(
    {
      value,
      onChange,
      flavour,
      assets,
      links,
      extensions,
      readOnly = false,
      sourceMode = false,
      onSourceModeChange,
      autoFocus,
      className,
      onKeyDown,
      placeholder: _placeholder,
    },
    ref,
  ) {
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const onChangeRef = useRef(onChange);
    const buildOptsRef = useRef<BuildOpts>({ readOnly, sourceMode, flavour, assets, links, extensions });
    buildOptsRef.current = { readOnly, sourceMode, flavour, assets, links, extensions };
    const sourceModeRef = useRef(sourceMode);
    const onSourceModeChangeRef = useRef(onSourceModeChange);
    onSourceModeChangeRef.current = onSourceModeChange;
    const lastEmittedRef = useRef(value);

    useEffect(() => { onChangeRef.current = onChange; }, [onChange]);

    // Mount once. Subsequent value updates are diffed against the
    // current buffer to avoid stomping local edits with echoed props.
    useEffect(() => {
      const parent = wrapperRef.current;
      if (!parent) return;

      const updateListener = EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          const md = u.state.doc.toString();
          lastEmittedRef.current = md;
          onChangeRef.current(md);
        }
      });

      const toggleKey = keymap.of([
        {
          key: "Mod-Alt-s",
          run: (target) => {
            const next = !sourceModeRef.current;
            sourceModeRef.current = next;
            target.dispatch({
              effects: previewCompartment.reconfigure(
                next ? [] : previewExtension(buildOptsRef.current),
              ),
            });
            onSourceModeChangeRef.current?.(next);
            return true;
          },
        },
      ]);

      const state = EditorState.create({
        doc: value,
        extensions: [toggleKey, ...buildExtensions(buildOptsRef.current), updateListener],
      });
      const view = new EditorView({ state, parent });
      viewRef.current = view;
      if (autoFocus) view.focus();

      return () => {
        view.destroy();
        viewRef.current = null;
      };
      // Mount-only.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // External value changes (cancel, fresh server load).
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      if (value === lastEmittedRef.current) return;
      const current = view.state.doc.toString();
      if (current === value) {
        lastEmittedRef.current = value;
        return;
      }
      lastEmittedRef.current = value;
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }, [value]);

    // Host-driven mode changes. The keybinding writes sourceModeRef itself,
    // so this only fires when the prop is what moved.
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      if (sourceModeRef.current === sourceMode) return;
      sourceModeRef.current = sourceMode;
      view.dispatch({
        effects: previewCompartment.reconfigure(
          sourceMode ? [] : previewExtension(buildOptsRef.current),
        ),
      });
    }, [sourceMode]);

    // readOnly lives in a compartment so flips reconfigure in place.
    // Rebuilding the state here would drop the update listener installed
    // at mount, and edits would stop reaching the host.
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: readOnlyCompartment.reconfigure(readOnlyExtension(readOnly)),
      });
    }, [readOnly]);

    useImperativeHandle(
      ref,
      () => ({
        get element() {
          return wrapperRef.current;
        },
        setContent(next: string) {
          const view = viewRef.current;
          if (!view) return;
          lastEmittedRef.current = next;
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: next },
          });
        },
        getMarkdown() {
          return viewRef.current?.state.doc.toString() ?? lastEmittedRef.current;
        },
        focus() {
          viewRef.current?.focus();
        },
      }),
      [],
    );

    return (
      <div
        ref={wrapperRef}
        className={`md-editor ${className ?? ""}`}
        onKeyDown={onKeyDown}
      />
    );
  },
);
