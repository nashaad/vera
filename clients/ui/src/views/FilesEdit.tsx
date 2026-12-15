import { useEffect, useRef } from "react";
import { CodeEditor, type CodeEditorRef } from "@corvines/code-editor/react";

import { installEditorStyle } from "../editor/style.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";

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

installEditorStyle();

export function openEditorFind(editor: CodeEditorRef | null | undefined): void {
    editor?.openFind();
}

export function FilesEdit({ bridge, path, text, version, wordWrap, tabSize, findRequest, targetLine, onChange }: FilesEditProps) {
    const editor = useRef<CodeEditorRef>(null);

    useEffect(() => () => bridge.reportFilesEditorFocus(false), [bridge]);

    useEffect(() => {
        if (findRequest === 0) return;
        openEditorFind(editor.current);
    }, [findRequest, path]);

    useEffect(() => {
        if (targetLine === undefined || !Number.isSafeInteger(targetLine.line) || targetLine.line < 1) return;
        editor.current?.scrollToLine(targetLine.line);
    }, [targetLine?.request, targetLine?.line, path]);

    return <div className="files-edit">
        <CodeEditor
            ref={editor}
            className="files-edit-surface"
            path={path}
            text={text}
            version={version}
            wordWrap={wordWrap}
            tabSize={tabSize}
            onChange={onChange}
            onFocus={() => bridge.reportFilesEditorFocus(true)}
            onBlur={() => bridge.reportFilesEditorFocus(false)}
        />
    </div>;
}
