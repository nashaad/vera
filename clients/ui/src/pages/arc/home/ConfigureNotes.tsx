import { useEffect, useRef, useState } from "react";

import type { HealthReport } from "../../../../../../packages/arc/src/health/report-types.ts";
import { NOTE_LIMIT } from "../../../../../../src/page-server/note-limit.ts";
import { OverlaySheet } from "../../../overlays/OverlaySheet.tsx";
import { plainSnippet } from "../../../overlays/search-items.ts";
import { useNotesSearch, type NotesSettings } from "../../../overlays/search-sources.ts";
import type { ArcHomeNote } from "../../../protocol/arcHomeSettings.ts";
import type { DesktopBridge } from "../../../protocol/bridge.ts";
import type { NotesPreviewResult, NotesSearchNote } from "../../../protocol/palette-sources.ts";
import { useTabShown } from "../../../workbench/tab-context.tsx";
import { useReturnFocus } from "./dialog-focus.ts";
import { lastAssessmentLine, leftOutText } from "./assessment-summary.ts";

// Matches the cap the desktop's previewNote applies to its text.
const PREVIEW_LIMIT = 4000;
// The Notes list sends this many characters of a note's text.
const NOTES_SNIPPET_LENGTH = 125;
const ALL_NOTES: NotesSettings = { sort: "", tag: undefined };

export interface ConfigureNotesProps {
    readonly notes: readonly ArcHomeNote[];
    // The last assessment, or undefined before the first one.
    readonly report?: HealthReport;
    readonly running: boolean;
    readonly bridge: DesktopBridge;
    save(notes: readonly ArcHomeNote[]): void;
    close(): void;
}

// A row is a chosen note or a search result. A chosen note that the search does not return still gets a row.
interface NoteRow {
    readonly id: string;
    readonly title: string;
    // The folders that hold the note. A note outside every folder has none.
    readonly path: string | undefined;
    // The first words of the note, or its folders when it has no text.
    readonly summary: string | undefined;
    readonly checked: boolean;
}

interface Preview {
    readonly id: string;
    readonly text: string;
    readonly reason: string | undefined;
}

export function ConfigureNotes(props: ConfigureNotesProps) {
    useReturnFocus();
    const [chosen, setChosen] = useState<readonly ArcHomeNote[]>(props.notes);
    const [typed, setTyped] = useState("");
    const [preview, setPreview] = useState<Preview | undefined>();
    const latestPreview = useRef(0);
    const searchBox = useRef<HTMLInputElement>(null);
    const shown = useTabShown();
    // Also runs when the page is shown again, which autofocus would not.
    useEffect(() => {
        if (shown) searchBox.current?.focus();
    }, [shown]);
    const search = useNotesSearch(typed, ALL_NOTES, true);
    const atLimit = chosen.length >= NOTE_LIMIT;
    const chosenIds = new Set(chosen.map((note) => note.id));
    const rows = noteRows(chosen, search.items, chosenIds);

    const toggle = (row: NoteRow, checked: boolean) => {
        if (checked) setChosen([...chosen, { id: row.id, title: row.title }]);
        else setChosen(chosen.filter((note) => note.id !== row.id));
    };
    const togglePreview = async (id: string) => {
        const request = ++latestPreview.current;
        if (preview?.id === id) return setPreview(undefined);
        const answer = await props.bridge.previewNote(id).catch(failedPreview);
        if (latestPreview.current !== request) return;
        setPreview(previewOf(id, answer));
    };

    return <OverlaySheet title="Configure assessment" name="arc-configure" className="arc-home-sheet" onClose={props.close} foot={<>
        <button type="button" className="session-button" onClick={props.close}>Cancel</button>
        <button type="button" className="session-button session-button-primary" onClick={() => props.save(chosen)}>Save selection</button>
    </>}>
        <div className="arc-home-dialog-body">
            <section className="arc-home-configure-intro">
                <h3>Choose notes for assessment</h3>
                <p className="arc-home-desc">Assess reads the selected notes for goals and constraints, then checks how the tasks support them. Leave everything unchecked to use tasks alone.</p>
                <p className="arc-home-muted">Save your selection, then click Assess on Home.</p>
                {props.report === undefined ? null : <LastAssessment report={props.report} />}
            </section>
            <input type="search" ref={searchBox} aria-label="Search notes" placeholder="Search notes" value={typed}
                onChange={(event) => setTyped(event.target.value)} />
            <div className="arc-home-configure-count">
                <span>{`${chosen.length} of ${NOTE_LIMIT} chosen`}</span>
                {chosen.length > 1 ? <button type="button" className="arc-home-link" onClick={() => setChosen([])}>Clear all</button> : null}
            </div>
            {atLimit ? <p className="arc-home-muted">An assessment reads at most {NOTE_LIMIT} notes.</p> : null}
            {props.running ? <p className="arc-home-muted">Used by the next assessment.</p> : null}
            {search.failure === undefined ? null : <p className="arc-home-error" role="alert">{search.failure}</p>}
            {search.pending && search.items.length === 0 ? <p className="arc-home-muted" role="status">Searching...</p> : null}
            <ul className="arc-home-configure-list">
                {rows.map((row) => <NoteItem key={row.id} row={row} shown={preview?.id === row.id ? preview : undefined}
                    disabled={!row.checked && atLimit} onToggle={(checked) => toggle(row, checked)} onPreview={() => void togglePreview(row.id)} />)}
            </ul>
            {search.more === undefined ? null : <button type="button" className="arc-home-link" onClick={search.more}>Load more</button>}
        </div>
    </OverlaySheet>;
}

function LastAssessment({ report }: { readonly report: HealthReport }) {
    const left = leftOutText(report.sources);
    return <>
        <p className="arc-home-muted">{lastAssessmentLine(report)}</p>
        {left === "" ? null : <p className="arc-home-muted">{left}</p>}
    </>;
}

function NoteItem({ row, shown, disabled, onToggle, onPreview }: {
    readonly row: NoteRow;
    readonly shown: Preview | undefined;
    readonly disabled: boolean;
    onToggle(checked: boolean): void;
    onPreview(): void;
}) {
    return <li className="arc-home-configure-item">
        <div className="arc-home-configure-line">
            <label className="arc-home-check">
                <input type="checkbox" checked={row.checked} disabled={disabled} onChange={(event) => onToggle(event.target.checked)} />
                <span className="arc-home-configure-name" title={row.path}>{row.title}</span>
            </label>
            <button type="button" className="arc-home-link" aria-label={`Preview ${row.title}`} aria-expanded={shown !== undefined}
                onClick={onPreview}>{shown === undefined ? "Preview" : "Hide"}</button>
        </div>
        {row.summary === undefined ? null : <p className="arc-home-desc arc-home-configure-summary">{row.summary}</p>}
        {shown === undefined ? null : <NotePreview preview={shown} />}
    </li>;
}

function NotePreview({ preview }: { readonly preview: Preview }) {
    if (preview.reason !== undefined) return <p className="arc-home-error arc-home-note-preview" role="alert">{preview.reason}</p>;
    const cut = preview.text.length >= PREVIEW_LIMIT;
    return <div className="arc-home-note-preview">
        {cut ? <p className="arc-home-muted">Only the first {PREVIEW_LIMIT} characters are shown.</p> : null}
        <div className="arc-home-note-text">{preview.text}</div>
    </div>;
}

function noteRows(chosen: readonly ArcHomeNote[], found: readonly NotesSearchNote[], chosenIds: ReadonlySet<string>): NoteRow[] {
    const foundIds = new Set(found.map((note) => note.id));
    const missing = chosen.filter((note) => !foundIds.has(note.id)).map((note) => ({
        id: note.id, title: note.title || note.id, path: undefined, summary: undefined, checked: true,
    }));
    const results = found.map((note) => {
        const path = note.path || undefined;
        return { id: note.id, title: note.title || "Untitled note", path, summary: firstWords(note) || path, checked: chosenIds.has(note.id) };
    });
    return [...missing, ...results];
}

// A text at the Notes list's length was cut, often inside a word. It then ends at the last whole word.
function firstWords(note: NotesSearchNote): string {
    const text = plainSnippet(note);
    if (note.snippet.length < NOTES_SNIPPET_LENGTH || text.endsWith("…")) return text;
    return `${text.replace(/\s+\S*$/, "")}…`;
}

function previewOf(id: string, answer: NotesPreviewResult): Preview {
    return answer.ok ? { id, text: answer.text, reason: undefined } : { id, text: "", reason: answer.reason };
}

function failedPreview(): NotesPreviewResult {
    return { ok: false, reason: "The note did not open." };
}
