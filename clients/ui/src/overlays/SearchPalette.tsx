import { lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { FIND_CLOSE_COMMAND, FIND_SHORTCUT } from "../commands/keys.ts";
import type { CommandRegistry } from "../commands/registry.ts";
import { useCommandVisibility } from "../extensions/useDesktopExtensions.tsx";
import { searchResultFindRequest } from "../find/search-result.ts";
import { useRouter } from "../pages/router.tsx";
import { useSurface } from "../state/useSurfaces.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { PaletteRow } from "./CommandPalette.tsx";
import { buildCommandItems, PALETTE_LIMIT, rankItems, sectionRows, type RankedItem } from "./palette.ts";
import { targetOf } from "./search-items.ts";
import {
    ACTIONS,
    actionRows,
    ALL_ACTIONS,
    ALL_RECENTS,
    SESSION_RECENTS,
    searchTabs,
    sessionGroups,
    sessionMatches,
    stepTab,
    type SearchKind,
} from "./search-kinds.ts";
import { usePageListing, useSearchOpen } from "./search-open.ts";
import { mixedRows, sourceRows, type LoadedSources } from "./search-rows.ts";
import { NOTES_SORTS, useArcProjects, useArcTasks, useArtifacts, useNotesSearch, useSchedules, type NotesSettings } from "./search-sources.ts";
import { takeSearchStart, type SearchStart } from "./search-start.ts";
import { useSessionContentSearch } from "./session-content-search.ts";
import { escapeTopSheet, useSheetLayer } from "./sheetStack.ts";

const NotesControls = lazy(() => import("./NotesSearchPanel.tsx").then((module) => ({ default: module.NotesControls })));
const NotesPreview = lazy(() => import("./NotesSearchPanel.tsx").then((module) => ({ default: module.NotesPreview })));

export interface SearchPaletteProps {
    readonly commands: CommandRegistry;
    readonly onClose: () => void;
}

const PLACEHOLDER: Readonly<Record<SearchKind, string>> = {
    all: "Search",
    actions: "Type a command name",
    sessions: "Search sessions by title or by what was said",
    notes: "Search notes",
    artifacts: "Search artifacts by title or session",
    scheduled: "Search schedules by id, session or cron",
    tasks: "Search Arc tasks",
    projects: "Search Arc projects",
};

const EMPTY: Readonly<Record<SearchKind, string>> = {
    all: "Nothing here yet",
    actions: "No commands yet",
    sessions: "No sessions yet",
    notes: "No notes yet",
    artifacts: "No artifacts yet",
    scheduled: "No schedules",
    tasks: "No tasks yet",
    projects: "No projects yet",
};

// Fields where arrows and Enter already mean something: the pin name, the sort select.
function takesKeys(element: HTMLElement): boolean {
    if (element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) return true;
    return element instanceof HTMLInputElement && element.type !== "checkbox" && element.type !== "radio";
}

function keepTabInside(event: KeyboardEvent<HTMLDivElement>): void {
    const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, select, textarea, button, [tabindex]"))
        .filter((element) => element.tabIndex >= 0 && !element.hasAttribute("disabled"));
    if (stops.length === 0) return;
    const at = stops.indexOf(event.target as HTMLElement);
    const next = event.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at < 0 || at === stops.length - 1 ? 0 : at + 1);
    event.preventDefault();
    stops[next]!.focus();
}

function notesSettingsOf(start: SearchStart | undefined): NotesSettings {
    const options = start?.options ?? {};
    return {
        method: options.method === "semantic" ? "semantic" : "keyword",
        sort: NOTES_SORTS.find(([value]) => value === options.sort)?.[0] ?? "",
        tag: options.tag === undefined || options.tag.length === 0 ? undefined : options.tag,
    };
}

// Cmd+K opens on Actions unless a page asked for a tab. All sits behind the searchAll flag because it asks every source at once.
export function SearchPalette({ commands, onClose }: SearchPaletteProps) {
    const { connection } = useViewEnvironment();
    const { navigate } = useRouter();
    const { run } = useWorkbench();
    const openTarget = useSearchOpen();
    const [start] = useState(takeSearchStart);
    const listing = usePageListing();
    const allShown = useSurface("searchAll");
    const arcShown = useSurface("arc");
    const tabs = useMemo(
        () => searchTabs({ all: allShown, notes: listing.notes, artifacts: listing.artifacts, arc: arcShown }),
        [allShown, listing.notes, listing.artifacts, arcShown],
    );
    const [kind, setKind] = useState<SearchKind>(start?.kind ?? "actions");
    const [query, setQuery] = useState(start?.query ?? "");
    const [active, setActive] = useState(0);
    const [notesSettings, setNotesSettings] = useState(() => notesSettingsOf(start));
    const [notesContext, setNotesContext] = useState(false);
    useSheetLayer({ close: onClose });
    const listRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const platform = window.veraDesktop?.platform ?? "";
    const isVisible = useCommandVisibility();
    const listed = connection.sessionRows;
    const sessionRows = useMemo(() => listed ?? [], [listed]);
    const shown = tabs.some((tab) => tab.kind === kind) ? kind : "actions";
    const shownKinds = useMemo(() => new Set(tabs.map((tab) => tab.kind)), [tabs]);
    const searching = query.trim().length > 0;
    const wants = (source: SearchKind) => shown === source || (shown === "all" && shownKinds.has(source));

    const commandItems = useMemo(
        () => buildCommandItems(commands.list().filter((command) => isVisible(command.id)), platform),
        [commands, platform, isVisible],
    );
    const found = useSessionContentSearch(query, sessionRows, shown === "sessions" || shown === "all");
    const notes = useNotesSearch(query, notesSettings, wants("notes") && (shown === "notes" || searching));
    const artifacts = useArtifacts(wants("artifacts"));
    const schedules = useSchedules(wants("scheduled"));
    const tasks = useArcTasks(query, wants("tasks"));
    const projects = useArcProjects(wants("projects"));

    const sessionNames = useMemo(() => new Map(sessionRows.map((row) => [row.id, row.name])), [sessionRows]);
    const sources = useMemo<LoadedSources>(() => ({
        notes: notes.items,
        artifacts: artifacts.items,
        schedules: schedules.items,
        tasks: tasks.items,
        projects: projects.items,
        sessionNames,
    }), [notes.items, artifacts.items, schedules.items, tasks.items, projects.items, sessionNames]);

    const ranked = useMemo<readonly RankedItem[]>(() => {
        const now = Date.now();
        if (shown === "actions") return rankItems(commandItems, query);
        if (shown !== "sessions" && shown !== "all") return sourceRows(shown, sources, query, now);
        const statuses = new Map(sessionRows.map((row) => [row.id, row.status]));
        const sessions = searching
            ? sessionMatches(found.rows, statuses, now).slice(0, PALETTE_LIMIT)
            : sessionGroups(sessionRows, now, shown === "all" ? ALL_RECENTS : SESSION_RECENTS);
        if (shown === "sessions") return sessions;
        return [...sessions, ...(searching ? mixedRows(sources, query, now, shownKinds) : []), ...actionRows(commandItems, query, ALL_ACTIONS)];
    }, [shown, commandItems, query, sessionRows, searching, found.rows, sources, shownKinds]);

    const sections = useMemo(() => sectionRows(ranked), [ranked]);
    const visibleRows = useMemo(() => sections.flatMap((section) => section.entries), [sections]);
    const highlight = active < visibleRows.length ? active : 0;
    const highlighted = visibleRows[highlight]?.ranked.item.id;
    const previewTarget = shown === "notes" && highlighted !== undefined ? targetOf(highlighted) : undefined;

    useEffect(() => {
        listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    }, [highlight]);

    const openSession = (agentId: string, label: string) => {
        const match = found.rows.find((row) => row.agentId === agentId);
        run(FIND_CLOSE_COMMAND);
        const request = match === undefined ? undefined : searchResultFindRequest(match.agentId, query.trim(), match.hits[0]);
        if (request !== undefined) run(FIND_SHORTCUT.command, request);
        navigate({ kind: "session", agentId, title: label });
    };

    const choose = (entry: RankedItem) => {
        onClose();
        if (entry.item.group === ACTIONS || shown === "actions") {
            commands.execute(entry.item.id);
            return;
        }
        const target = targetOf(entry.item.id);
        if (target === undefined) {
            openSession(entry.item.id, entry.item.label);
            return;
        }
        openTarget(target, target.kind === "schedule" ? entry.item.detail : entry.item.label);
    };

    const switchTo = (next: SearchKind) => {
        setKind(next);
        setActive(0);
    };

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement;
        const search = inputRef.current;
        const inSearch = target === search;
        if (event.key === "Escape") {
            event.preventDefault();
            escapeTopSheet();
            return;
        }
        if (event.key === "Tab") {
            keepTabInside(event);
            return;
        }
        if (search === null || !inSearch && takesKeys(target)) return;
        if (!inSearch) {
            // Focus left the field (a Tab, a click on a control): arrows bring it back and still act.
            if (!event.key.startsWith("Arrow")) return;
            search.focus();
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            const atEdge = !inSearch || (event.key === "ArrowLeft"
                ? search.selectionStart === 0 && search.selectionEnd === 0
                : search.selectionStart === search.value.length);
            if (!atEdge) return;
            event.preventDefault();
            switchTo(stepTab(tabs, shown, event.key === "ArrowRight" ? 1 : -1));
            return;
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const count = visibleRows.length;
            if (count === 0) return;
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((current) => (current + step + count) % count);
            return;
        }
        if (event.key === "Enter") {
            event.preventDefault();
            const entry = visibleRows[highlight];
            if (entry !== undefined) choose(entry.ranked);
        }
    };

    const status = shown === "actions" ? undefined
        : shown === "sessions" ? found
            : shown === "notes" ? notes
                : shown === "artifacts" ? artifacts
                    : shown === "scheduled" ? schedules
                        : shown === "tasks" ? tasks
                            : shown === "projects" ? projects : found;
    const waiting = status !== undefined && status.pending && (shown !== "sessions" && shown !== "all" || searching);
    const emptyText = shown === "actions" && commandItems.length > 0 ? "No matching commands"
        : searching ? `Nothing matches “${query.trim()}”.` : EMPTY[shown];

    return (
        <div
            className="sheet-scrim palette-scrim"
            onClick={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <div
                className="palette search-palette"
                role="dialog"
                aria-modal="true"
                data-overlay="palette"
                data-kind={shown}
                data-context={shown === "notes" && notesContext ? "more" : undefined}
                onKeyDown={onKeyDown}
            >
                <div className="palette-input">
                    <input
                        ref={inputRef}
                        autoFocus
                        data-search="true"
                        aria-label="Command palette"
                        placeholder={PLACEHOLDER[shown]}
                        value={query}
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setActive(0);
                        }}
                    />
                    <button type="button" className="search-palette-close" aria-label="Close" onClick={onClose}>×</button>
                </div>
                <div className="search-palette-tabs" role="tablist" aria-label="What to search">
                    {tabs.map((tab) => (
                        <button
                            key={tab.kind}
                            type="button"
                            role="tab"
                            tabIndex={-1}
                            aria-selected={tab.kind === shown}
                            data-kind={tab.kind}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => switchTo(tab.kind)}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>
                {shown === "notes" ? (
                    <Suspense fallback={null}>
                        <NotesControls settings={notesSettings} onSettings={(next) => { setNotesSettings(next); setActive(0); }}
                            context={notesContext} onContext={setNotesContext} query={query} />
                    </Suspense>
                ) : null}
                <div className="search-palette-body">
                    <div className="palette-list" role="listbox" ref={listRef}>
                        {status?.failure !== undefined ? <div className="palette-note">{status.failure}</div> : null}
                        {shown === "notes" && notes.indexing ? <div className="palette-note">Indexing notes. Semantic results appear when it finishes.</div> : null}
                        {ranked.length === 0 && !waiting && status?.failure === undefined ? <div className="palette-empty">{emptyText}</div> : null}
                        {sections.map((section) => (
                            <div key={section.title || "all"} role="presentation">
                                {section.title === "" ? null : <div className="palette-group">{section.title}</div>}
                                {section.entries.map((entry) => (
                                    <PaletteRow
                                        key={`${section.title}:${entry.ranked.item.id}`}
                                        mode={entry.ranked.item.group === ACTIONS || shown === "actions" ? "commands"
                                            : targetOf(entry.ranked.item.id) === undefined ? "sessions" : "items"}
                                        entry={entry.ranked}
                                        selected={entry.index === highlight}
                                        onHover={() => setActive(entry.index)}
                                        onRun={() => choose(entry.ranked)}
                                    />
                                ))}
                            </div>
                        ))}
                        {shown === "notes" && notes.more !== undefined ? (
                            <button type="button" className="palette-note search-palette-more" onMouseDown={(event) => event.preventDefault()} onClick={notes.more}>
                                Show more notes
                            </button>
                        ) : null}
                        {found.truncated && (shown === "sessions" || shown === "all") ? <div className="palette-note">Showing the first sessions that match. Add words to narrow it.</div> : null}
                    </div>
                    {shown === "notes" ? (
                        <Suspense fallback={null}>
                            <NotesPreview noteId={previewTarget?.kind === "note" ? previewTarget.id : undefined}
                                onOpen={(id) => { onClose(); openTarget({ kind: "note", id }, ""); }} />
                        </Suspense>
                    ) : null}
                </div>
                <div className="palette-foot" aria-hidden="true">
                    <span><kbd className="kbd">↑↓</kbd>Select</span>
                    <span><kbd className="kbd">←</kbd><kbd className="kbd">→</kbd>Change type</span>
                    <span><kbd className="kbd">↵</kbd>{shown === "actions" ? "Run" : "Open"}</span>
                    <span><kbd className="kbd">esc</kbd>Close</span>
                </div>
            </div>
        </div>
    );
}
