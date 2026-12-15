import { Suspense, lazy, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { RefreshIcon } from "../components/Icons.tsx";
import { BrowserCommands } from "../extensions/BrowserCommands.tsx";
import { desktopExtensions, subscribeDesktopExtensions } from "../extensions/state.ts";

import { MAX_FILE_PREVIEW_BYTES, type DesktopBridge, type FileEditDisk, type FileLineChange, type FilePreview as Preview } from "../protocol/bridge.ts";
import { Markdown } from "../session/Markdown.tsx";
import { isMarkdownFile, type FileTabMode } from "./file-tabs.ts";
import { markdownDraftPreview } from "./markdown-draft-preview.ts";
import { byteSize, pathUnder } from "./files.ts";
import { FileBreadcrumbs } from "./FileBreadcrumbs.tsx";
import { FilesCode } from "./FilesCode.tsx";
import { useTurnsEnded } from "./useTurnsEnded.ts";

const FilesEdit = lazy(() => import("./FilesEdit.tsx").then((module) => ({ default: module.FilesEdit })));

export interface FileEditNotice {
    readonly kind: "error" | "conflict";
    readonly reason: string;
    readonly disk?: FileEditDisk;
}

export interface FilePreviewProps {
    readonly bridge: DesktopBridge;
    readonly path: string;
    readonly folder: string;
    readonly sessionId: string | undefined;
    readonly visible: boolean;
    readonly running: boolean;
    readonly mode: FileTabMode;
    readonly onModeChange: (mode: FileTabMode) => void;
    readonly wordWrap: boolean;
    readonly scrollPastEnd: boolean;
    readonly tabSize: 2 | 4 | 8;
    readonly targetLine?: { readonly line: number; readonly request: number };
    readonly editing: boolean;
    readonly dirty: boolean;
    readonly overBudget: boolean;
    readonly draftText: string;
    readonly draftSize: number;
    readonly sourceVersion: number;
    readonly saving: boolean;
    readonly notice: FileEditNotice | undefined;
    readonly findRequest: number;
    readonly reloadVersion: number;
    readonly onBeginEdit: () => void;
    readonly onSave: () => void;
    readonly onDraftChange: (text: string) => void;
    readonly onCleanDisk: (read: Extract<import("../protocol/bridge.ts").FileEditRead, { readonly ok: true }>) => void;
    readonly onCompare: () => void;
    readonly onDismissNotice: () => void;
}

interface ActiveScope {
    readonly token: string;
    readonly url: string;
    readonly path: string;
    readonly folder: string;
}

interface Shown {
    readonly path: string;
    readonly preview: Preview;
    readonly changes: readonly FileLineChange[];
}

// Read again when the pane comes back into view and when a turn ends, keeping the last text on screen meanwhile.
export function FilePreview({ bridge, folder, path, sessionId, visible, running, mode, onModeChange, wordWrap, scrollPastEnd, tabSize, targetLine, editing, dirty, overBudget, draftText, draftSize, sourceVersion, saving, notice, findRequest, reloadVersion, onBeginEdit, onSave, onDraftChange, onCleanDisk, onCompare, onDismissNotice }: FilePreviewProps) {
    const extensions = useSyncExternalStore(subscribeDesktopExtensions, desktopExtensions, desktopExtensions);
    const suffix = path.split(".").pop()?.toLowerCase();
    const markdown = isMarkdownFile(path);
    const supported = !markdown && suffix !== undefined && (extensions?.some((entry) => entry.enabled && entry.filePreviews?.includes(suffix)) ?? false);
    const [openedScope, setScope] = useState<ActiveScope | undefined>();
    const scope = openedScope?.path === path && openedScope.folder === folder && visible && mode === "preview" ? openedScope : undefined;
    const [error, setError] = useState<string | undefined>();
    const [round, setRound] = useState(0);
    const [shown, setShown] = useState<Shown | undefined>(undefined);
    const turnsEnded = useTurnsEnded(running);

    useEffect(() => {
        if (!visible || editing) return;
        let current = true;
        void Promise.all([
            bridge.readFilePreview(path, folder),
            bridge.readFileChanges(folder, pathUnder(folder, path)).catch(() => null),
        ]).then(([preview, changes]) => {
            if (current) setShown({ path, preview, changes: changes ?? [] });
        });
        return () => {
            current = false;
        };
    }, [bridge, folder, path, visible, editing, turnsEnded, reloadVersion]);

    useEffect(() => {
        if (!visible || !editing || dirty || sessionId === undefined) return;
        let current = true;
        void bridge.readFileForEdit(sessionId, path).then((read) => {
            if (current && read.ok) onCleanDisk(read);
        }).catch(() => {});
        return () => { current = false; };
    }, [bridge, sessionId, path, visible, editing, dirty, turnsEnded, reloadVersion, onCleanDisk]);

    useEffect(() => {
        if (!visible || editing || mode !== "preview" || !supported) return;
        let current = true;
        let token: string | undefined;
        setScope(undefined);
        setError(undefined);
        void bridge.openLocalPreview(folder, path).then((result) => {
            if (!result.ok) { if (current) setError(result.reason); return; }
            if (!current) { bridge.closeLocalPreview(result.token); return; }
            token = result.token;
            setScope({ ...result, path, folder });
        }).catch(() => { if (current) setError("That file cannot be previewed."); });
        return () => { current = false; if (token !== undefined) bridge.closeLocalPreview(token); };
    }, [bridge, folder, path, visible, mode, supported, editing]);

    const draftPreview = useMemo(() => editing && markdown && mode === "preview"
        ? markdownDraftPreview(draftText, draftSize)
        : undefined, [editing, markdown, mode, draftText, draftSize]);
    const preview = draftPreview ?? (shown?.path === path ? shown.preview : undefined);
    const frameName = scope === undefined ? undefined : `preview-${scope.token}`;

    const budgetBar = editing && overBudget ? <p className="file-preview-note" role="alert">This draft is over the edit budget. Reduce it or close another edited file before saving.</p> : null;

    const noticeBar = notice === undefined ? null : <div className="file-edit-notice" data-kind={notice.kind} role="alert">
        <span>{notice.reason}</span>
        {notice.kind === "conflict" && notice.disk !== undefined ? <button type="button" className="session-button" onClick={onCompare}>Compare with Disk</button> : null}
        <button type="button" className="icon-button" aria-label="Dismiss" title="Dismiss" onClick={onDismissNotice}>×</button>
    </div>;

    const viewControls = markdown || supported ? <div className="local-preview-controls">
        <div className="right-seg" role="group" aria-label="File view">
            <button type="button" className="right-seg-option" data-on={mode === "source"} aria-pressed={mode === "source"} onClick={() => onModeChange("source")}>Source</button>
            <button type="button" className="right-seg-option" data-on={mode === "preview"} aria-pressed={mode === "preview"} onClick={() => onModeChange("preview")}>Preview</button>
        </div>
        {supported && mode === "preview" ? <>
            <button type="button" className="icon-button" aria-label="Reload" title="Reload" data-page-reload="" disabled={scope === undefined} onClick={() => setRound((value) => value + 1)}><RefreshIcon /></button>
            <BrowserCommands hasPage={visible && scope !== undefined} onError={setError} frameName={frameName} />
        </> : null}
    </div> : null;

    const editBar = markdown || sessionId !== undefined ? <div className="file-edit-tools">
        {markdown ? viewControls : null}
        {sessionId === undefined ? null : editing ? <>
            <span className={overBudget ? "file-edit-state file-edit-state--over" : dirty ? "file-edit-state file-edit-state--dirty" : "file-edit-state"}>{overBudget ? "Over edit budget" : dirty ? "Unsaved changes" : "Saved"}</span>
            <button type="button" className="session-button" disabled={saving || !dirty || overBudget} onClick={onSave}>{saving ? "Saving…" : "Save"}</button>
        </> : <button type="button" className="session-button" onClick={onBeginEdit}>Edit</button>}
    </div> : null;

    if (editing && (!markdown || mode === "source")) {
        return <div className="file-preview">
            {editBar}
            {budgetBar}
            {noticeBar}
            <FileBreadcrumbs folder={folder} path={path} />
            <Suspense fallback={<p className="file-preview-note">Opening editor…</p>}>
                <FilesEdit
                    bridge={bridge}
                    path={path}
                    text={draftText}
                    version={sourceVersion}
                    wordWrap={wordWrap}
                    tabSize={tabSize}
                    findRequest={findRequest}
                    targetLine={markdown ? targetLine : undefined}
                    onChange={onDraftChange}
                />
            </Suspense>
        </div>;
    }

    return (
        <div className="file-preview">
            {editBar}
            {budgetBar}
            {noticeBar}
            {markdown ? null : viewControls}
            {mode === "source" || !supported ? <PreviewBody
                markdown={markdown && mode === "preview"}
                preview={preview}
                sessionId={sessionId}
                folder={folder}
                path={path}
                wordWrap={wordWrap}
                scrollPastEnd={scrollPastEnd}
                tabSize={tabSize}
                targetLine={targetLine}
                changes={preview === undefined || shown?.path !== path ? [] : shown.changes}
            /> : <>
                {error === undefined ? null : <p className="file-preview-note" role="alert">{error}</p>}
                {visible && scope !== undefined ? <iframe key={`${scope.token}:${round}`} className="browser-frame local-preview-frame" name={frameName} title="File preview" src={scope.url} sandbox="allow-scripts allow-same-origin allow-forms" /> : null}
            </>}
        </div>
    );
}

interface PreviewBodyProps {
    readonly markdown: boolean;
    readonly preview: Preview | undefined;
    readonly sessionId: string | undefined;
    readonly folder: string;
    readonly path: string;
    readonly wordWrap: boolean;
    readonly scrollPastEnd: boolean;
    readonly tabSize: 2 | 4 | 8;
    readonly targetLine?: { readonly line: number; readonly request: number };
    readonly changes: readonly FileLineChange[];
}

export function PreviewBody({ markdown, preview, ...codeProps }: PreviewBodyProps) {
    if (preview === undefined) return <p className="file-preview-note">Reading…</p>;
    if (!preview.ok) return <p className="file-preview-note">{preview.reason}</p>;
    if (preview.text === "") return <p className="file-preview-note">Empty file</p>;
    return (
        <>
            {preview.cut ? (
                <p className="file-preview-note">Showing the first {byteSize(MAX_FILE_PREVIEW_BYTES)} of {byteSize(preview.size)}.</p>
            ) : null}
            {markdown
                ? <div className="markdown-file-preview"><Markdown text={preview.text} document /></div>
                : <FilesCode {...codeProps} contents={preview.text} />}
        </>
    );
}
