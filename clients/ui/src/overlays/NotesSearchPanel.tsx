import { useEffect, useState } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import { NOTES_SORTS, type NotesSettings } from "./search-sources.ts";

export interface NotesControlsProps {
    readonly settings: NotesSettings;
    readonly onSettings: (next: NotesSettings) => void;
    readonly context: boolean;
    readonly onContext: (next: boolean) => void;
    readonly query: string;
}

// Settings that only the Notes tab reads. Loaded on first use of the tab.
export function NotesControls({ settings, onSettings, context, onContext, query }: NotesControlsProps) {
    const [naming, setNaming] = useState(false);
    const [name, setName] = useState("");
    const [note, setNote] = useState<string>();
    const pin = () => {
        const title = name.trim();
        const bridge = window.veraDesktop as DesktopBridge | undefined;
        if (title.length === 0 || bridge === undefined) return;
        setNaming(false);
        setNote("Pinning...");
        bridge.pinNotesSearch({ title, query: query.trim(), method: settings.method, sort: settings.sort }).then(
            (result) => setNote(result.ok ? `Pinned “${title}” to Notes.` : result.reason),
            () => setNote("The search could not be pinned."),
        );
    };
    return (
        <div className="search-palette-notes-controls">
            <button
                type="button"
                className="search-palette-chip"
                aria-pressed={settings.method === "semantic"}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSettings({ ...settings, method: settings.method === "semantic" ? "keyword" : "semantic" })}
            >
                {settings.method === "semantic" ? "Semantic" : "Keyword"}
            </button>
            <select aria-label="Sort notes" value={settings.sort} onChange={(event) => onSettings({ ...settings, sort: event.target.value })}>
                {NOTES_SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            {settings.tag === undefined ? null : (
                <button type="button" className="search-palette-chip" aria-label={`Remove tag ${settings.tag}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => onSettings({ ...settings, tag: undefined })}>
                    #{settings.tag} ×
                </button>
            )}
            <label className="search-palette-check">
                <input type="checkbox" checked={context} onChange={(event) => onContext(event.target.checked)} />
                Show more context
            </label>
            {naming ? (
                <span className="search-palette-pin">
                    <input
                        autoFocus
                        aria-label="Name for the pinned search"
                        placeholder="Name this search"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); pin(); }
                            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setNaming(false); }
                        }}
                    />
                    <button type="button" onClick={pin} disabled={name.trim().length === 0}>Pin</button>
                </span>
            ) : (
                <button type="button" className="search-palette-chip" onClick={() => { setName(query.trim()); setNaming(true); setNote(undefined); }}>
                    Pin search
                </button>
            )}
            {note === undefined ? null : <span className="search-palette-pin-note" role="status">{note}</span>}
        </div>
    );
}

export interface NotesPreviewProps {
    readonly noteId: string | undefined;
    readonly onOpen: (id: string) => void;
}

interface Preview {
    readonly id: string;
    readonly title: string;
    readonly text: string;
    readonly failure: string | undefined;
}

const PREVIEW_DELAY_MS = 120;

// The highlighted note's opening. Only the shown note's text is held.
export function NotesPreview({ noteId, onOpen }: NotesPreviewProps) {
    const [preview, setPreview] = useState<Preview>();
    useEffect(() => {
        if (noteId === undefined) return;
        let live = true;
        const timer = window.setTimeout(() => {
            const bridge = window.veraDesktop as DesktopBridge | undefined;
            if (bridge === undefined) return;
            bridge.previewNote(noteId).then((result) => {
                if (!live) return;
                setPreview(result.ok
                    ? { id: noteId, title: result.title, text: result.text, failure: undefined }
                    : { id: noteId, title: "", text: "", failure: result.reason });
            }, () => { if (live) setPreview({ id: noteId, title: "", text: "", failure: "Preview unavailable." }); });
        }, PREVIEW_DELAY_MS);
        return () => { live = false; window.clearTimeout(timer); };
    }, [noteId]);
    if (noteId === undefined) return <aside className="search-palette-preview" aria-label="Note preview" />;
    const shown = preview?.id === noteId ? preview : undefined;
    return (
        <aside className="search-palette-preview" aria-label="Note preview">
            <div className="search-palette-preview-head">
                <span className="search-palette-preview-title">{shown?.title ?? ""}</span>
                <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => onOpen(noteId)}>Open</button>
            </div>
            {shown === undefined ? <div className="palette-note">Loading...</div>
                : shown.failure !== undefined ? <div className="palette-note">{shown.failure}</div>
                    : <pre className="search-palette-preview-text">{shown.text}</pre>}
        </aside>
    );
}

