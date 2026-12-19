import { arcInsertItems, insertMenu, tableGrid } from "@corvines/markdown-editor";
import { MarkdownEditor } from "@corvines/markdown-editor/react";
import { Compartment, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, placeholder as placeholderText } from "@codemirror/view";
import { useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";

import type { ArcImageLoader } from "../../session/arc-image.tsx";
import { arcFormats, formatEdit, type ArcFormat } from "./arc-format.ts";
import { imageFileHandlers, maxLengthFilter, referencePlace as placeReference, type InsertImages, type ReferencePlace } from "./arc-editor-input.ts";
import { arcImagePreview, type ArcImageLoaderSlot } from "./arc-image-widget.ts";

export interface ArcFieldHandle {
    focus: () => void;
    selection: () => { start: number; end: number } | undefined;
    // Where a reference for this range goes, or undefined when no editor is mounted.
    referencePlace: (start: number, end: number) => ReferencePlace | undefined;
    // Replaces the text with the smallest edit, so undo and the widgets outside it stay put.
    setText: (text: string, caret: number) => void;
}

interface ArcMarkdownFieldProps {
    value: string;
    inputLabel: string;
    placeholder: string;
    disabled?: boolean;
    maxLength?: number;
    autoFocus?: boolean;
    sourceMode: boolean;
    onSourceModeChange: (sourceMode: boolean) => void;
    loadImage: ArcImageLoader | null;
    onChange: (value: string) => void;
    onImages: InsertImages;
    onFull: () => void;
    handleRef?: Ref<ArcFieldHandle>;
    onReady?: () => void;
}

export default function ArcMarkdownField(props: ArcMarkdownFieldProps) {
    const view = useRef<EditorView | null>(null);
    const latest = useRef(props);
    latest.current = props;
    // Child effects run first, so the editor view exists when this runs.
    useEffect(() => {
        latest.current.onReady?.();
    }, []);
    const imageLoader = useRef<ArcImageLoaderSlot>({ current: props.loadImage });
    imageLoader.current.current = props.loadImage;
    const sourceMode = props.sourceMode;
    const [previews] = useState(() => new Compartment());
    const formattedPreviews = () => [arcImagePreview(imageLoader.current), tableGrid];
    const [extensions] = useState<Extension[]>(() => [
        ViewPlugin.define((editor) => {
            view.current = editor;
            return { destroy() { view.current = null; } };
        }),
        EditorView.contentAttributes.of({ "aria-label": props.inputLabel }),
        placeholderText(props.placeholder),
        insertMenu({ items: arcInsertItems, slash: true }),
        maxLengthFilter(() => latest.current.maxLength, () => latest.current.onFull()),
        imageFileHandlers(() => latest.current.onImages),
        previews.of(props.sourceMode ? [] : formattedPreviews()),
    ]);
    // Source mode shows the markdown of every line, so the image and table previews go with the other previews.
    function changeSourceMode(next: boolean) {
        props.onSourceModeChange(next);
        view.current?.dispatch({ effects: previews.reconfigure(next ? [] : formattedPreviews()) });
    }
    useLayoutEffect(() => {
        const handle: ArcFieldHandle = {
            focus: () => view.current?.focus(),
            selection: () => {
                const range = view.current?.state.selection.main;
                return range && { start: range.from, end: range.to };
            },
            referencePlace: (start, end) => {
                const editor = view.current;
                return editor ? placeReference(editor.state, start, end) : undefined;
            },
            setText: (text, caret) => {
                const editor = view.current;
                if (editor) replaceText(editor, text, caret);
            },
        };
        if (typeof props.handleRef === "function") props.handleRef(handle);
        else if (props.handleRef) props.handleRef.current = handle;
        return () => {
            if (typeof props.handleRef === "function") props.handleRef(null);
            else if (props.handleRef) props.handleRef.current = null;
        };
    }, [props.handleRef]);
    // Switching the view leaves the text alone, so the buttons stay live while the field is disabled.
    function chooseMode(next: boolean) {
        if (next !== sourceMode) changeSourceMode(next);
        view.current?.focus();
    }
    function format(choice: ArcFormat) {
        const editor = view.current;
        if (!editor) return;
        const { from, to } = editor.state.selection.main;
        const edit = formatEdit(editor.state.doc.toString(), from, to, choice);
        editor.dispatch({
            changes: { from: edit.from, to: edit.to, insert: edit.insert },
            selection: { anchor: edit.selectionStart, head: edit.selectionEnd },
        });
        editor.focus();
    }
    return <>
        <div className="arc-md-toolbar"><div className="arc-format-tools" role="group" aria-label="Markdown formatting">
            {arcFormats.map((choice) => <button key={choice.name} type="button" className="ghost-btn" aria-label={choice.name} title={choice.name}
                disabled={props.disabled} onClick={() => format(choice)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={choice.path} /></svg>
            </button>)}
            </div>
            <div className="right-seg arc-md-mode" role="group" aria-label="Editor mode">
                <button type="button" className="right-seg-option" aria-pressed={!sourceMode} data-on={!sourceMode} onClick={() => chooseMode(false)}>Formatted</button>
                <button type="button" className="right-seg-option" aria-pressed={sourceMode} data-on={sourceMode} onClick={() => chooseMode(true)}>Markdown</button>
            </div>
        </div>
        <MarkdownEditor className="arc-md-surface" value={props.value} onChange={props.onChange} extensions={extensions}
            readOnly={props.disabled} sourceMode={sourceMode} onSourceModeChange={changeSourceMode} autoFocus={props.autoFocus} />
    </>;
}

function replaceText(editor: EditorView, text: string, caret: number) {
    const old = editor.state.doc.toString();
    let start = 0;
    while (start < old.length && start < text.length && old[start] === text[start]) start++;
    let oldEnd = old.length;
    let newEnd = text.length;
    while (oldEnd > start && newEnd > start && old[oldEnd - 1] === text[newEnd - 1]) { oldEnd--; newEnd--; }
    editor.dispatch({ changes: { from: start, to: oldEnd, insert: text.slice(start, newEnd) }, selection: { anchor: caret } });
    editor.focus();
}
