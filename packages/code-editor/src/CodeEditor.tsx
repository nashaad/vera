import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { mountCodeEditor, type CodeEditorHandle, type TabSize } from "./mount";

export interface CodeEditorProps {
    path: string;
    text: string;
    version?: number;
    wordWrap: boolean;
    tabSize: TabSize;
    onChange?: (text: string) => void;
    onFocus?: () => void;
    onBlur?: () => void;
    className?: string;
}

export interface CodeEditorRef {
    openFind(): void;
    scrollToLine(line: number): void;
    focus(): void;
}

// A change of path mounts a fresh editor, so each file starts with its own history.
// A `text` prop equal to the document (the echo of the last onChange) changes nothing.
export const CodeEditor = forwardRef<CodeEditorRef, CodeEditorProps>(function CodeEditor(props, ref) {
    const hostRef = useRef<HTMLDivElement>(null);
    const handleRef = useRef<CodeEditorHandle | null>(null);
    const latest = useRef(props);
    latest.current = props;

    useImperativeHandle(ref, () => ({
        openFind: () => handleRef.current?.openFind(),
        scrollToLine: (line) => handleRef.current?.scrollToLine(line),
        focus: () => handleRef.current?.focus(),
    }), []);

    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const current = latest.current;
        const handle = mountCodeEditor(host, {
            path: current.path,
            text: current.text,
            wordWrap: current.wordWrap,
            tabSize: current.tabSize,
            onChange: (text) => latest.current.onChange?.(text),
            onFocus: () => latest.current.onFocus?.(),
            onBlur: () => latest.current.onBlur?.(),
        });
        handleRef.current = handle;
        return () => {
            handle.destroy();
            handleRef.current = null;
        };
    }, [props.path]);

    useEffect(() => {
        handleRef.current?.setText(props.text);
    }, [props.text, props.version]);

    useEffect(() => {
        handleRef.current?.setOptions({ wordWrap: props.wordWrap, tabSize: props.tabSize });
    }, [props.wordWrap, props.tabSize]);

    return <div ref={hostRef} className={props.className} />;
});
