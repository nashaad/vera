import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { CodeEditor, type CodeEditorRef } from "@corvines/code-editor/react";

import { FILES_FIND_COMMAND, FILES_SAVE_COMMAND } from "../commands/keys.ts";
import { FileIcon } from "../components/Icons.tsx";
import { installEditorStyle } from "../editor/style.ts";
import type { ConfigFileRead, DesktopBridge, FileEditSave } from "../protocol/bridge.ts";
import { copyText } from "../session/copyText.ts";
import { OverlaySheet } from "./OverlaySheet.tsx";
import { CONFIG_EXAMPLES, type ConfigExample } from "./config-examples.ts";

installEditorStyle();

export interface ConfigFileSheetProps {
    readonly onClose: () => void;
}

interface Notice {
    readonly tone: "success" | "danger";
    readonly text: string;
}

interface Loaded {
    readonly name: string;
    readonly path: string;
    readonly revision: string;
    readonly saved: string;
    readonly text: string;
}

const TAB_SIZE = 2;
const COPY_NOTE_MS = 1500;

interface CopyResult {
    readonly title: string;
    readonly ok: boolean;
}

export function ConfigFileSheet({ onClose }: ConfigFileSheetProps) {
    const bridge = window.veraDesktop as DesktopBridge | undefined;
    const editor = useRef<CodeEditorRef>(null);
    const [loaded, setLoaded] = useState<Loaded | undefined>(undefined);
    const [loadError, setLoadError] = useState<string | undefined>(undefined);
    const [text, setText] = useState("");
    const [notice, setNotice] = useState<Notice | undefined>(undefined);
    const [conflict, setConflict] = useState(false);
    const [saving, setSaving] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const dirty = loaded !== undefined && text !== loaded.saved;

    // Save and close read the latest draft through these refs, so a stale event handler never saves old text.
    const latest = useRef({ loaded, text, dirty });
    latest.current = { loaded, text, dirty };

    useEffect(() => {
        if (bridge === undefined) {
            setLoadError("Vera config files open only in the desktop app.");
            return undefined;
        }
        let alive = true;
        // The window holds Cmd+S and Cmd+F for this sheet while it is open, as it does for the Files editor.
        bridge.reportFilesEditorFocus(true);
        bridge.readConfigFile().then((result: ConfigFileRead) => {
            if (!alive) return;
            if (!result.ok) {
                setLoadError(result.reason);
                return;
            }
            setLoaded({ name: result.name, path: result.path, revision: result.revision, saved: result.text, text: result.text });
            setText(result.text);
        }, () => {
            if (alive) setLoadError("Vera could not read this file.");
        });
        return () => {
            alive = false;
            bridge.reportFilesEditorFocus(false);
        };
    }, [bridge]);

    async function save(): Promise<boolean> {
        const current = latest.current;
        if (bridge === undefined || current.loaded === undefined || saving || !current.dirty) return false;
        const sent = current.text;
        setSaving(true);
        setNotice(undefined);
        const result: FileEditSave = await bridge.saveConfigFile(current.loaded.revision, sent).catch(
            (): FileEditSave => ({ ok: false, kind: "error", reason: "Vera could not save this file." }),
        );
        setSaving(false);
        if (result.ok) {
            setLoaded({ ...current.loaded, revision: result.revision, saved: sent });
            setConflict(false);
            setNotice({ tone: "success", text: "Saved. Restart the host or the app for the change to take effect." });
            return true;
        }
        if (result.kind === "conflict") {
            setConflict(true);
            setNotice({ tone: "danger", text: `${current.loaded.name} changed on disk. Reload it to see the file as it is now.` });
            return false;
        }
        setNotice({ tone: "danger", text: result.reason });
        return false;
    }

    function keepEditing(): void {
        setConfirming(false);
        editor.current?.focus();
    }

    // Reload discards the draft. It is only offered after a stale save or on explicit request.
    async function reload(): Promise<void> {
        if (bridge === undefined) return;
        const result = await bridge.readConfigFile().catch((): ConfigFileRead => ({ ok: false, reason: "Vera could not read this file." }));
        if (!result.ok) {
            setLoadError(result.reason);
            return;
        }
        setLoaded({ name: result.name, path: result.path, revision: result.revision, saved: result.text, text: result.text });
        setText(result.text);
        setConflict(false);
        setNotice(undefined);
    }

    const ready = loaded !== undefined;
    useEffect(() => {
        if (ready) editor.current?.focus();
    }, [ready]);

    const saveRef = useRef(save);
    saveRef.current = save;
    const findRef = useRef<() => void>(() => {});
    findRef.current = () => editor.current?.openFind();

    useEffect(() => window.veraDesktop?.onEvent((event) => {
        if (event.type !== "command") return;
        if (event.id === FILES_SAVE_COMMAND) void saveRef.current();
        if (event.id === FILES_FIND_COMMAND) findRef.current();
    }), []);

    function requestClose(): void {
        if (latest.current.dirty) setConfirming(true);
        else onClose();
    }

    // Escape inside the find panel closes the panel only. CodeMirror handles it first; this keeps the
    // sheet's window-level Escape from also closing the sheet.
    function keepFindEscape(event: KeyboardEvent<HTMLDivElement>): void {
        if (event.key !== "Escape") return;
        if ((event.target as Element).closest(".cm-search") !== null) event.stopPropagation();
    }

    const name = loaded?.name ?? "config.json";
    return (
        <>
            <OverlaySheet
                wide
                className="config-file-sheet"
                name="config-file"
                Icon={FileIcon}
                title={name}
                head={loaded === undefined ? null : <span className="config-file-path"><bdi>{loaded.path}</bdi></span>}
                onClose={requestClose}
                onEscape={requestClose}
                foot={
                    <div className="config-file-foot">
                        <span className="config-file-state">{dirty ? "Unsaved changes" : ""}</span>
                        <button type="button" className="button" disabled={!dirty || saving || conflict} onClick={() => void save()}>
                            {saving ? "Saving" : "Save"}
                        </button>
                    </div>
                }
            >
                <p className="dialog-note" data-tone="muted">
                    Saved changes may need a restart of the host or the app before they take effect. A config that Vera cannot load is not saved.
                </p>
                {notice === undefined ? null : <p className="dialog-note" data-tone={notice.tone} role={notice.tone === "danger" ? "alert" : "status"}>{notice.text}</p>}
                {conflict ? <div className="dialog-actions"><button type="button" className="ghost-btn" onClick={() => void reload()}>Reload from disk</button></div> : null}
                {loadError !== undefined ? <p className="dialog-note" data-tone="danger" role="alert">{loadError}</p> : null}
                {loaded === undefined || loadError !== undefined ? null : (
                    <div className="config-file-workspace">
                        <div className="config-file-editor" onKeyDown={keepFindEscape}>
                            <CodeEditor
                                ref={editor}
                                className="config-file-surface"
                                path={loaded.name}
                                text={loaded.text}
                                wordWrap={false}
                                tabSize={TAB_SIZE}
                                onChange={(value) => {
                                    setText(value);
                                    setNotice((shown) => (shown?.tone === "success" ? undefined : shown));
                                }}
                            />
                        </div>
                        <ConfigExamples />
                    </div>
                )}
            </OverlaySheet>
            {confirming ? (
                <OverlaySheet
                    prompt
                    name="config-file-discard"
                    Icon={FileIcon}
                    title="Unsaved changes"
                    onClose={keepEditing}
                    foot={
                        <div className="config-file-foot">
                            <button type="button" className="button" onClick={keepEditing}>Keep editing</button>
                            <button type="button" className="button request-danger" onClick={onClose}>Discard</button>
                            <button
                                type="button"
                                className="button"
                                data-default-action
                                onClick={() => void save().then((ok) => {
                                    if (ok) onClose();
                                    else keepEditing();
                                })}
                            >
                                Save and close
                            </button>
                        </div>
                    }
                >
                    <p className="dialog-text">{name} has changes that are not saved. Save them before closing, or discard them.</p>
                </OverlaySheet>
            ) : null}
        </>
    );
}

// Copy only puts the snippet on the clipboard; nothing is inserted into the file.
function ConfigExamples() {
    const [result, setResult] = useState<CopyResult | undefined>(undefined);

    useEffect(() => {
        if (result === undefined) return undefined;
        const timer = setTimeout(() => setResult(undefined), COPY_NOTE_MS);
        return () => clearTimeout(timer);
    }, [result]);

    async function copy(example: ConfigExample): Promise<void> {
        const ok = await copyText(example.snippet);
        setResult({ title: example.title, ok });
    }

    return (
        <aside className="config-examples" aria-labelledby="config-examples-heading">
            <h2 id="config-examples-heading" className="config-examples-heading">Examples</h2>
            {CONFIG_EXAMPLES.map((example) => (
                <section key={example.title} className="config-example" data-example={example.title}>
                    <h3 className="config-example-title">{example.title}</h3>
                    <p className="config-example-description">{example.description}</p>
                    <pre className="config-example-code"><code>{example.snippet}</code></pre>
                    <button type="button" className="ghost-btn" onClick={() => void copy(example)}>
                        {result?.title === example.title ? (result.ok ? "Copied" : "Copy failed") : "Copy"}
                    </button>
                </section>
            ))}
        </aside>
    );
}
