import {
    forwardRef,
    useEffect,
    useImperativeHandle,
    useRef,
    type KeyboardEvent,
} from "react";
import { mountMarkdownEditor, type MarkdownEditorHandle as CoreHandle, type MarkdownEditorOptions } from "./mount";

export interface MarkdownEditorHandle {
    element: HTMLElement | null;
    setContent: (value: string) => void;
    getMarkdown: () => string;
    focus: () => void;
}

interface Props extends Omit<MarkdownEditorOptions, "onChange" | "className"> {
    onChange: (markdown: string) => void;
    placeholder?: string;
    className?: string;
    onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
}

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, Props>(
    function MarkdownEditor(
        {
            value,
            onChange,
            flavour,
            assets,
            links,
            onFollowLink,
            extensions,
            readOnly = false,
            sourceMode = false,
            onSourceModeChange,
            autoFocus,
            className,
            onKeyDown,
        },
        ref,
    ) {
        const wrapperRef = useRef<HTMLDivElement | null>(null);
        const editorRef = useRef<CoreHandle | null>(null);
        const onChangeRef = useRef(onChange);
        onChangeRef.current = onChange;
        const onSourceModeChangeRef = useRef(onSourceModeChange);
        onSourceModeChangeRef.current = onSourceModeChange;
        const lastEmittedRef = useRef(value);

        const emit = (markdown: string) => {
            lastEmittedRef.current = markdown;
            onChangeRef.current(markdown);
        };
        // Replacing the text from props or the handle still reports it through onChange.
        const replace = (next: string) => {
            const editor = editorRef.current;
            if (!editor) return;
            lastEmittedRef.current = next;
            if (editor.getValue() === next) return;
            editor.setValue(next);
            emit(next);
        };

        useEffect(() => {
            const parent = wrapperRef.current;
            if (!parent) return;
            const editor = mountMarkdownEditor(parent, {
                value,
                onChange: emit,
                flavour,
                assets,
                links,
                onFollowLink,
                extensions,
                readOnly,
                sourceMode,
                onSourceModeChange: (next) => onSourceModeChangeRef.current?.(next),
                autoFocus,
            });
            editorRef.current = editor;
            return () => {
                editor.destroy();
                editorRef.current = null;
            };
            // Mount-only: later prop changes go through the effects below.
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, []);

        useEffect(() => {
            if (value !== lastEmittedRef.current) replace(value);
        }, [value]);

        useEffect(() => {
            editorRef.current?.setSourceMode(sourceMode);
        }, [sourceMode]);

        useEffect(() => {
            editorRef.current?.setReadOnly(readOnly);
        }, [readOnly]);

        useImperativeHandle(
            ref,
            () => ({
                get element() {
                    return wrapperRef.current;
                },
                setContent: replace,
                getMarkdown: () => editorRef.current?.getValue() ?? lastEmittedRef.current,
                focus: () => editorRef.current?.focus(),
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
