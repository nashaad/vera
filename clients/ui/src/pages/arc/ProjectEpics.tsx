import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import type { ArcEpicSummary, Epic, EpicInput, EpicListOptions, EpicProgress, EpicRef, Page, ProjectInput } from "../../../../../packages/arc/src/types.ts";

import { ScopedTaskLink } from "./ScopedTaskLink.tsx";
import { EpicDescription } from "./EpicDescription.tsx";
import { ArcDocument } from "./ArcDocument.tsx";
import { ChevronRightIcon } from "../../components/Icons.tsx";
import { ARC_PAGE_REQUEST_TIMEOUT_MS } from "../../state/frameBudget.ts";
import { useArcDesktop } from "./ArcDesktop.tsx";
import { ArcPageController } from "./page-controller.ts";
import { sameArcError, sameArcPage, useArcList, useArcPageVisibility } from "./live-controls.tsx";
import { windowArcRequestBudget } from "./request-budget.ts";
import { useDefaultAction } from "../../overlays/useDefaultAction.ts";

export interface ProjectEpicsSource {
    listEpics(options: EpicListOptions, signal?: AbortSignal): Promise<Page<ArcEpicSummary>>;
    getEpic(ref: EpicRef): Promise<Epic | null>;
    createEpic(input: EpicInput): Promise<Epic>;
    updateEpic(ref: EpicRef, patch: Partial<ProjectInput>): Promise<Epic>;
    archiveEpic(ref: EpicRef): Promise<Epic>;
    unarchiveEpic(ref: EpicRef): Promise<Epic>;
    epicProgress(refs: EpicRef[], signal?: AbortSignal): Promise<EpicProgress[]>;
}

interface EpicConfirmation {
    epic: ArcEpicSummary;
    action: "complete" | "archive" | "reopen" | "unarchive";
}

interface EpicConfirmationDialogProps {
    desktop: boolean;
    confirmation: EpicConfirmation;
    disabled: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}

function EpicConfirmationDialog({ desktop, confirmation, disabled, onConfirm, onCancel }: EpicConfirmationDialogProps) {
    const dialog = useRef<HTMLDivElement>(null);
    useDefaultAction(dialog);
    const action = confirmation.action[0]!.toUpperCase() + confirmation.action.slice(1);
    return <div ref={dialog} className={desktop ? "arc-epic-confirmation" : undefined} role="alertdialog" aria-label={`${action} ${confirmation.epic.name}`}>
        <p>{action} {confirmation.epic.name}?</p>
        <div className="arc-create-actions">
            <button type="button" className="solid-btn" data-default-action disabled={disabled} onClick={onConfirm}>Confirm</button>
            <button type="button" className="ghost-btn" disabled={disabled} onClick={onCancel}>Cancel</button>
        </div>
    </div>;
}

interface ProjectEpicsProps {
    project: string;
    projectName: string;
    source: ProjectEpicsSource;
}

interface EpicRow {
    epic: ArcEpicSummary;
    progress: EpicProgress | undefined;
}

export function ProjectEpics(props: ProjectEpicsProps) {
    const visibility = useArcPageVisibility();
    if (!visibility) return <section aria-label={`Epics in ${props.projectName}`} />;
    return <VisibleProjectEpics {...props} visibility={visibility} />;
}

function VisibleProjectEpics({ project, projectName, source, visibility }: ProjectEpicsProps & { visibility: NonNullable<ReturnType<typeof useArcPageVisibility>> }) {
    const desktop = useArcDesktop();
    const [open, setOpen] = useState(false);
    const [summaryKey, setSummaryKey] = useState<number | null>(null);
    const [includeArchived, setIncludeArchived] = useState(false);
    const controller = useMemo(() => new ArcPageController<EpicRow, boolean>({
        query: false,
        limit: 25,
        visibility,
        samePage: sameArcPage,
        sameError: sameArcError,
        fetch: async ({ query, cursor, limit, signal }) => {
            const page = await source.listEpics({ project: Number(project), cursor, limit, ...(query ? { includeArchived: true } : {}) }, signal);
            if (signal.aborted) throw new Error("Request cancelled.");
            if (page.items.length > limit) throw new Error("The epic page exceeds the limit.");
            const progress = page.items.length ? await source.epicProgress(page.items.map((item) => item.key), signal) : [];
            return { items: page.items.map((epic) => ({ epic, progress: progress.find((item) => item.epic === epic.key) })), nextCursor: page.nextCursor };
        },
    }), [project, source, visibility]);
    const state = useArcList(controller, open);
    const page = state.page;
    const [error, setError] = useState<string | null>(null);
    const [unknown, setUnknown] = useState(false);
    const [refreshedEpic, setRefreshedEpic] = useState<Epic | null>(null);
    const unknownEpic = useRef<number | null>(null);
    const checkingUnknown = useRef(false);
    const section = useRef<HTMLElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const recoveryFocus = useRef<HTMLElement | null>(null);
    const [refreshingUnknown, setRefreshingUnknown] = useState(false);
    const [busy, setBusy] = useState(false);
    const active = useRef(false);
    const pending = useRef<AbortController | null>(null);
    const [creating, setCreating] = useState(false);
    const [editing, setEditing] = useState<number | null>(null);
    const [name, setName] = useState("");
    const [brief, setBrief] = useState("");
    const [originalName, setOriginalName] = useState("");
    const [confirmation, setConfirmation] = useState<EpicConfirmation | null>(null);
    const formOpener = useRef<HTMLButtonElement | null>(null);
    const confirmationOpener = useRef<HTMLButtonElement | null>(null);
    const focusTarget = useRef<HTMLButtonElement | null>(null);
    const newEpic = useRef<HTMLButtonElement | null>(null);
    const epicList = useRef<HTMLDivElement | null>(null);
    const restoreFocus = useRef(false);
    const focusAfterRefresh = useRef<number[] | null>(null);
    const pageFocus = useRef<{ button: HTMLButtonElement; origin: Element | null; moved: boolean } | null>(null);
    const pagingControls = useRef<HTMLDivElement | null>(null);
    const lastFocused = useRef<EventTarget | null>(null);

    useEffect(() => {
        const onFocus = (event: FocusEvent) => {
            lastFocused.current = event.target;
            if (pageFocus.current && event.target !== pageFocus.current.origin) pageFocus.current.moved = true;
            if (restoreFocus.current) restoreFocus.current = false;
        };
        document.addEventListener("focusin", onFocus);
        return () => document.removeEventListener("focusin", onFocus);
    }, []);

    useEffect(() => {
        const pendingPage = pageFocus.current;
        if (!pendingPage || state.loading) return;
        pageFocus.current = null;
        if (pendingPage.moved) return;
        const button = pagingControls.current?.querySelector<HTMLButtonElement>(`[data-page-action="${pendingPage.button.dataset.pageAction}"]`);
        if (button && !button.disabled) button.focus();
        else epicList.current?.focus();
    }, [state.loading, state.page, state.error]);

    useEffect(() => {
        if (!restoreFocus.current || busy || refreshingUnknown || (focusAfterRefresh.current && state.loading)) return;
        restoreFocus.current = false;
        const keys = focusAfterRefresh.current;
        focusAfterRefresh.current = null;
        const recovery = recoveryFocus.current;
        recoveryFocus.current = null;
        const recoveryTarget = recovery?.isConnected ? recovery : recovery === null ? null : inputRef.current;
        if (recoveryTarget?.isConnected && !(recoveryTarget as HTMLButtonElement).disabled) {
            recoveryTarget.focus();
            return;
        }
        const target = keys === null ? focusTarget.current : keys
            .map((key) => epicList.current?.querySelector<HTMLButtonElement>(`[data-arc-epic="${key}"] button:not(:disabled)`))
            .find((button) => button?.isConnected);
        if (target?.isConnected && !target.disabled) target.focus();
        else newEpic.current?.focus();
    });

    useEffect(() => () => { pending.current?.abort(); }, []);

    useEffect(() => {
        if (!refreshingUnknown || checkingUnknown.current || state.loading) return;
        setRefreshingUnknown(false);
        if (!state.error && state.page && !state.stale) {
            setUnknown(false);
            setError(null);
        }
    }, [refreshingUnknown, state.loading, state.error, state.page, state.stale]);

    useEffect(() => {
        if (!confirmation || confirmation.action !== "complete" || busy || unknown) return;
        const current = page?.items.find((item) => item.epic.key === confirmation.epic.key)?.epic;
        if (!current || current.status !== "completed") return;
        const dialog = section.current?.querySelector('[role="alertdialog"]');
        const activeElement = document.activeElement;
        const opener = confirmationOpener.current;
        const lostOpener = activeElement === document.body && lastFocused.current === opener;
        section.current?.dispatchEvent(new window.CustomEvent("arc-epic-completed", {
            bubbles: true,
            detail: { name: current.name, focused: Boolean(dialog?.contains(activeElement) || activeElement === opener || lostOpener) },
        }));
        setConfirmation(null);
    }, [page, confirmation, busy, unknown]);

    function currentOpener(opener: HTMLButtonElement | null, epicKey: number | null, action: "rename" | "complete" | "archive" | "reopen" | "unarchive"): HTMLButtonElement | null {
        if (opener?.isConnected) return opener;
        if (epicKey === null) return newEpic.current;
        return epicList.current?.querySelector<HTMLButtonElement>(`[data-arc-epic="${epicKey}"] [data-arc-epic-action="${action}"]`) ?? null;
    }

    async function mutate(action: () => Promise<unknown>, confirmed: EpicConfirmation | null) {
        if (active.current || unknown) return;
        active.current = true;
        const origin = document.activeElement;
        let moved = false;
        const onFocus = (event: FocusEvent) => { if (event.target !== origin) moved = true; };
        document.addEventListener("focusin", onFocus);
        setBusy(true);
        setError(null);
        setRefreshedEpic(null);
        const abort = new AbortController();
        pending.current = abort;
        const waitingDeadline = setTimeout(() => abort.abort(), ARC_PAGE_REQUEST_TIMEOUT_MS);
        let lease;
        try {
            lease = await windowArcRequestBudget.acquire(abort.signal);
        } catch (cause) {
            active.current = false;
            setBusy(false);
            setError(cause instanceof Error ? cause.message : "Could not start the request.");
            document.removeEventListener("focusin", onFocus);
            return;
        } finally {
            clearTimeout(waitingDeadline);
            if (pending.current === abort) pending.current = null;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("deadline")), ARC_PAGE_REQUEST_TIMEOUT_MS);
        });
        const request = Promise.resolve().then(action);
        void request.finally(() => lease.release()).catch(() => {});
        try {
            await Promise.race([request, timeout]);
            restoreFocus.current = !moved;
            if (confirmed) {
                const keys = page?.items.map(({ epic }) => epic.key) ?? [];
                const index = keys.indexOf(confirmed.epic.key);
                focusAfterRefresh.current = confirmed.action !== "archive" || includeArchived
                    ? [confirmed.epic.key]
                    : index < 0 ? [] : [...keys.slice(index + 1), ...keys.slice(0, index).reverse()];
            } else {
                focusTarget.current = currentOpener(formOpener.current, editing, "rename");
            }
            setCreating(false);
            setEditing(null);
            setConfirmation(null);
            setName("");
            controller.refreshNow();
        } catch (cause) {
            const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : null;
            const outcomeUnknown = typeof cause === "object" && cause !== null && "outcomeUnknown" in cause && cause.outcomeUnknown === true;
            if (!moved && !confirmed && (creating || editing !== null)) {
                restoreFocus.current = true;
                recoveryFocus.current = inputRef.current;
            }
            if (!outcomeUnknown && typeof code === "string" && ["invalid_request", "not_found", "conflict", "too_large", "unavailable"].includes(code)) {
                const message = cause instanceof Error && cause.message ? cause.message : "Could not update epic.";
                setError(code === "conflict" && /already exists/i.test(message) ? `An epic named "${name.trim()}" already exists in ${projectName}.` : message);
            } else {
                unknownEpic.current = confirmed?.epic.key ?? editing;
                setUnknown(true);
                setError(editing === null && !confirmed
                    ? "The epic may have been created. Refresh before trying again."
                    : "The outcome is unknown. Refresh before trying again.");
            }
        } finally {
            if (timer !== undefined) clearTimeout(timer);
            document.removeEventListener("focusin", onFocus);
            active.current = false;
            setBusy(false);
        }
    }

    async function refreshUnknown() {
        if (refreshingUnknown) return;
        const origin = document.activeElement;
        let moved = false;
        const onFocus = (event: FocusEvent) => { if (event.target !== origin) moved = true; };
        document.addEventListener("focusin", onFocus);
        checkingUnknown.current = true;
        setRefreshingUnknown(true);
        setRefreshedEpic(null);
        try {
            if (unknownEpic.current !== null) {
                const current = await source.getEpic(unknownEpic.current);
                if (!current) throw new Error("Epic not found.");
                setRefreshedEpic(current);
            }
            if (!moved) {
                restoreFocus.current = true;
                recoveryFocus.current = inputRef.current ?? epicList.current;
            }
            checkingUnknown.current = false;
            controller.refreshNow();
        } catch (cause) {
            checkingUnknown.current = false;
            if (!moved) {
                restoreFocus.current = true;
                recoveryFocus.current = inputRef.current ?? epicList.current;
            }
            setError(`The outcome is unknown. Could not reload epic. ${cause instanceof Error ? cause.message : "Try again."}`);
            setRefreshingUnknown(false);
        } finally {
            document.removeEventListener("focusin", onFocus);
        }
    }

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const value = name.trim();
        if (!value || busy || unknown) return;
        if (editing !== null) {
            if (value === originalName) {
                cancelForm();
                setConfirmation(null);
                return;
            }
            void mutate(() => source.updateEpic(editing, { name: value }), null);
        } else void mutate(() => source.createEpic({ project: Number(project), name: value, ...(brief ? { brief } : {}) }), null);
    }

    function cancelForm() {
        restoreFocus.current = true;
        focusTarget.current = currentOpener(formOpener.current, editing, "rename");
        setCreating(false);
        setEditing(null);
        setRefreshedEpic(null);
    }

    function cancelConfirmation() {
        restoreFocus.current = true;
        focusTarget.current = confirmation
            ? currentOpener(confirmationOpener.current, confirmation.epic.key, confirmation.action)
            : confirmationOpener.current;
        setConfirmation(null);
        setRefreshedEpic(null);
    }

    function form() {
        return <form className={desktop ? "arc-create-form arc-epic-form" : "arc-create-form"} onSubmit={submit}>
            <label>Epic name<input ref={inputRef} aria-label="Epic name" value={name} maxLength={500} disabled={busy} onChange={(event) => setName(event.target.value)} /></label>
            {desktop && creating ? <ArcDocument label="Summary" inputLabel="Epic summary" value={brief} editing disabled={busy} onChange={setBrief} /> : null}
            <div className="arc-create-actions">
                <button type="submit" className="solid-btn" disabled={busy || unknown || !name.trim()}>{editing === null ? "Create epic" : "Save name"}</button>
                <button type="button" className="ghost-btn" disabled={busy || unknown} onClick={cancelForm}>Cancel</button>
            </div>
        </form>;
    }

    return <section ref={section} aria-label={`Epics in ${projectName}`}>
        <div className="arc-create-actions">
            <button type="button" className={desktop ? "ghost-btn arc-epic-disclosure" : "ghost-btn"} aria-expanded={open} onClick={() => setOpen(!open)}>{desktop ? <ChevronRightIcon className="arc-epic-chevron" /> : null}Epics</button>
            {open ? <button type="button" className="filter-pill" aria-pressed={includeArchived} onClick={() => {
                const next = !includeArchived;
                pageFocus.current = null;
                setIncludeArchived(next);
                controller.setQuery(next);
            }}>Show archived</button> : null}
            {open ? <button ref={newEpic} type="button" className="ghost-btn" disabled={busy || unknown} onClick={(event) => {
                formOpener.current = event.currentTarget;
                setEditing(null);
                setName("");
                setBrief("");
                setCreating(true);
            }}>New epic</button> : null}
        </div>
        {open ? <div ref={epicList} tabIndex={-1} className="arc-items arc-epic-list">
            {refreshedEpic ? <p className="arc-meta">Current epic: {refreshedEpic.name} · {refreshedEpic.status === "completed" ? "Completed" : refreshedEpic.status === "in_progress" ? "In progress" : "Planned"} · {refreshedEpic.archivedAt ? "Archived" : "Not archived"}</p> : null}
            {creating || (editing !== null && page && !page.items.some((item) => item.epic.key === editing)) ? form() : null}
            {error ? <div role="alert"><span>{error}</span>{unknown ? <span className="arc-create-actions"><button type="button" className="ghost-btn" disabled={refreshingUnknown || state.loading} onClick={() => void refreshUnknown()}>{refreshingUnknown ? "Refreshing..." : "Refresh"}</button></span> : null}</div> : null}
            {state.error ? <p role="alert">{state.error instanceof Error ? state.error.message : "Could not load epics."} <button type="button" className="ghost-btn" onClick={() => controller.refreshNow()}>Retry</button></p> : null}
            {!page && !state.error ? <p role="status">Loading epics.</p> : null}
            {page && page.items.length === 0 ? <p className="arc-meta">No epics to show.</p> : null}
            {page?.items.map(({ epic, progress }) => {
                const valid = progress && Number.isSafeInteger(progress.total) && Number.isSafeInteger(progress.done)
                    && Number.isSafeInteger(progress.open) && Number.isSafeInteger(progress.blocked) && Number.isSafeInteger(progress.percentDone)
                    && progress.done >= 0 && progress.open >= 0 && progress.blocked >= 0 && progress.blocked <= progress.open
                    && progress.done + progress.open <= progress.total && progress.percentDone >= 0 && progress.percentDone <= 100;
                return <div key={epic.key} data-arc-epic={epic.key}>
                    <div className="arc-create-actions"><ScopedTaskLink scope={{ project: Number(project), projectName, epic: epic.key, epicName: epic.name }}>{epic.name}</ScopedTaskLink><span className="arc-state-label" data-status={epic.archivedAt ? "archived" : epic.status}>{epic.status === "completed" ? "Completed" : epic.status === "in_progress" ? "In progress" : "Planned"}{epic.archivedAt ? " · Archived" : ""}</span></div>
                    {valid ? <div className="arc-progress"><progress className="arc-progress-track" aria-label={`${epic.name} progress`} value={progress.done} max={progress.total || 1} /><span>{progress.done}/{progress.total} ({progress.percentDone}%) · {progress.open} open · {progress.blocked} blocked</span></div> : <p role="alert">Progress not available.</p>}
                    <div className="arc-create-actions">
                        {!epic.archivedAt ? <><button type="button" className="ghost-btn" data-arc-epic-action="rename" disabled={busy || unknown} onClick={(event) => {
                            formOpener.current = event.currentTarget;
                            setCreating(false);
                            setEditing(epic.key);
                            setName(epic.name);
                            setOriginalName(epic.name);
                        }}>Rename</button>
                        {epic.status !== "completed" ? <button type="button" className="ghost-btn" data-arc-epic-action="complete" disabled={busy || unknown} onClick={(event) => {
                            confirmationOpener.current = event.currentTarget;
                            setConfirmation({ epic, action: "complete" });
                        }}>Complete</button> : <button type="button" className="ghost-btn" data-arc-epic-action="reopen" disabled={busy || unknown} onClick={(event) => {
                            confirmationOpener.current = event.currentTarget;
                            setConfirmation({ epic, action: "reopen" });
                        }}>Reopen</button>}
                        <button type="button" className="ghost-btn" data-arc-epic-action="archive" disabled={busy || unknown} onClick={(event) => {
                            confirmationOpener.current = event.currentTarget;
                            setConfirmation({ epic, action: "archive" });
                        }}>Archive</button></> : <button type="button" className="ghost-btn" data-arc-epic-action="unarchive" disabled={busy || unknown} onClick={(event) => {
                            confirmationOpener.current = event.currentTarget;
                            setConfirmation({ epic, action: "unarchive" });
                        }}>Unarchive</button>}
                    </div>
                    {desktop ? <button type="button" className="ghost-btn" aria-expanded={summaryKey === epic.key}
                        onClick={() => setSummaryKey(summaryKey === epic.key ? null : epic.key)}>Summary</button> : null}
                    {desktop && summaryKey === epic.key ? <EpicDescription epic={epic} source={source} refresh={() => controller.refreshNow()} /> : null}
                    {editing === epic.key ? form() : null}
                    {confirmation?.epic.key === epic.key ? <EpicConfirmationDialog
                        desktop={desktop} confirmation={confirmation} disabled={busy || unknown}
                        onConfirm={() => void mutate(() => confirmation.action === "archive" ? source.archiveEpic(confirmation.epic.key) : confirmation.action === "unarchive" ? source.unarchiveEpic(confirmation.epic.key) : source.updateEpic(confirmation.epic.key, { status: confirmation.action === "reopen" ? "in_progress" : "completed" }), confirmation)}
                        onCancel={cancelConfirmation} /> : null}
                </div>;
            })}
            {page && (state.backCount > 0 || page.nextCursor !== null) ? <div ref={pagingControls} className="arc-board-pagination">
                <button type="button" className="ghost-btn" data-page-action="back" disabled={busy || state.loading || state.backCount === 0} onClick={(event) => { pageFocus.current = { button: event.currentTarget, origin: document.activeElement, moved: false }; controller.previous(); }}>Back</button>
                <button type="button" className="ghost-btn" data-page-action="next" disabled={busy || state.loading || page.nextCursor === null} onClick={(event) => { pageFocus.current = { button: event.currentTarget, origin: document.activeElement, moved: false }; controller.next(); }}>Next</button>
            </div> : null}
        </div> : null}
    </section>;
}
