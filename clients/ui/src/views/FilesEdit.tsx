import { CodeView, EditProvider, type CodeViewHandle, type EditProviderProps } from "@pierre/diffs/react";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import type { CodeViewItem } from "@pierre/diffs";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import { diffOptions } from "../session/diff/pierreOptions.ts";
import { currentEditTheme } from "../session/diff/pierreTheme.ts";
import type { FileEditRead } from "../protocol/bridge.ts";

export interface FilesEditProps {
    readonly bridge: DesktopBridge;
    readonly path: string;
    readonly text: string;
    readonly version: number;
    readonly wordWrap: boolean;
    readonly tabSize: 2 | 4 | 8;
    readonly findRequest: number;
    readonly targetLine?: { readonly line: number; readonly request: number };
    readonly onChange: (text: string) => void;
}

const createEditor: EditorFactory<undefined, undefined> = (type, options) => new Editor(type, options);

function macPlatform(): boolean {
    return navigator.userAgent.includes("Mac");
}

// The panel is Pierre's own; a keydown on its content element is the documented way in.
function editorContent(root: HTMLElement | null): HTMLElement | undefined {
    const host = root?.querySelector<HTMLElement>("diffs-container");
    return host?.shadowRoot?.querySelector<HTMLElement>('[contenteditable="true"]') ?? undefined;
}

const PREFILL_WORD_LIMIT = 1_000;

// A collapsed caret expands to the whole word to prefill Find. A very long
// token makes that prefill an invalid regular expression, so open Find with a
// one-character selection and restore the caret after the panel is created.
function longWordAtCaret(editor: Editor<"file", undefined, undefined>): boolean {
    const state = editor.getEditState();
    const document = state?.document;
    const primary = state?.editor.selections?.at(-1);
    if (document === undefined || primary === undefined) return false;
    if (document.offsetAt(primary.start) !== document.offsetAt(primary.end)) return false;
    const line = document.getLineText(primary.start.line);
    let left = primary.start.character;
    while (left > 0 && !/\s/.test(line[left - 1] ?? "")) left -= 1;
    let right = primary.start.character;
    while (right < line.length && !/\s/.test(line[right] ?? "")) right += 1;
    if (right - left <= PREFILL_WORD_LIMIT) return false;
    const character = primary.start.character;
    if (character > 0) {
        editor.setSelections([{ start: { line: primary.start.line, character: character - 1 }, end: { line: primary.start.line, character }, direction: "forward" }]);
    } else if (line.length > 0) {
        editor.setSelections([{ start: { line: primary.start.line, character: 0 }, end: { line: primary.start.line, character: 1 }, direction: "forward" }]);
    } else if (primary.start.line > 0) {
        const previous = document.getLineText(primary.start.line - 1);
        const end = { line: primary.start.line - 1, character: previous.length };
        editor.setSelections([{ start: { line: primary.start.line - 1, character: Math.max(0, previous.length - 1) }, end, direction: "forward" }]);
    } else if (document.lineCount > 1) {
        editor.setSelections([{ start: { line: 0, character: 0 }, end: { line: 1, character: 0 }, direction: "forward" }]);
    } else {
        return false;
    }
    return true;
}

export function openEditorFind(root: HTMLElement | null, editor: Editor<"file", undefined, undefined> | undefined): void {
    const content = editorContent(root);
    if (content === undefined) return;
    editor?.focus();
    const restore = editor?.getViewState();
    const temporary = editor !== undefined && longWordAtCaret(editor);
    const mac = macPlatform();
    try {
        content.dispatchEvent(new KeyboardEvent("keydown", {
            key: "f",
            code: "KeyF",
            metaKey: mac,
            ctrlKey: !mac,
            bubbles: true,
            cancelable: true,
            composed: true,
        }));
    } finally {
        if (temporary && restore !== undefined) editor?.setViewState(restore);
    }
}

export function FilesEdit({ bridge, path, text, version, wordWrap, tabSize, findRequest, targetLine, onChange }: FilesEditProps) {
    const view = useRef<CodeViewHandle<undefined, undefined> | null>(null);
    const root = useRef<HTMLDivElement>(null);
    const [theme, setTheme] = useState(currentEditTheme);

    useEffect(() => {
        if (typeof MutationObserver === "undefined") return;
        const observer = new MutationObserver(() => {
            const next = currentEditTheme();
            setTheme((previous) => (previous.name === next.name ? previous : next));
        });
        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-theme", "data-color-scheme", "style"],
        });
        return () => observer.disconnect();
    }, []);
    const item = useMemo<CodeViewItem<undefined>>(() => ({
        id: path,
        type: "file",
        file: { name: path, contents: text },
        edit: true,
        version,
    }), [path, text, version]);
    const provider = useMemo<EditProviderProps<undefined, undefined>>(() => ({
        createEditor: (type, options, key) => createEditor(type, {
            ...options,
            onFocus: () => { bridge.reportFilesEditorFocus(true); options.onFocus?.(); },
            onBlur: () => { bridge.reportFilesEditorFocus(false); options.onBlur?.(); },
        }, key),
    }), [bridge]);

    useEffect(() => () => bridge.reportFilesEditorFocus(false), [bridge]);

    useEffect(() => {
        if (findRequest === 0) return;
        openEditorFind(root.current, view.current?.getEditor(path) as Editor<"file", undefined, undefined> | undefined);
    }, [findRequest, path]);

    useEffect(() => {
        if (targetLine === undefined || !Number.isSafeInteger(targetLine.line) || targetLine.line < 1) return;
        view.current?.scrollTo({ type: "line", id: path, lineNumber: targetLine.line, align: "center", behavior: "smooth" });
    }, [targetLine?.request, targetLine?.line, path]);

    const options = useMemo(() => ({
        ...diffOptions("unified", wordWrap ? "wrap" : "scroll"),
        theme: theme.name,
        themeType: theme.type,
        enableLineSelection: false,
        enableGutterUtility: false,
    }), [wordWrap, theme]);

    return <div className="files-code files-edit" ref={root} style={{ "--files-code-tab-size": tabSize } as CSSProperties}>
        <EditProvider {...provider}>
            <CodeView<undefined, undefined>
                disableWorkerPool
                ref={view}
                items={[item]}
                options={options}
                onItemEditChange={(event) => onChange(event.editor.getText())}
                onItemEditComplete={() => "reject"}
            />
        </EditProvider>
    </div>;
}
