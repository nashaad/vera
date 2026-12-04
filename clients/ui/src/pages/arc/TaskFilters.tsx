import { useContext, useEffect, useRef, useState, type ChangeEvent, type ReactNode, type Ref } from "react";
import type { CommentKind, ProjectRef, TaskListOptions, TaskStatus } from "../../../../../packages/arc/src/types.ts";
import { FilterIcon, SearchIcon } from "../../components/Icons.tsx";
import { ARC_STALE_AFTER_MS } from "../../state/frameBudget.ts";
import { TaskViewNavigationContext } from "./TaskViewNavigation.tsx";
import { ArcProjectPicker } from "./ProjectPicker.tsx";
import type { ArcTaskCreateSource } from "./create-source.ts";
import type { SessionRow } from "../../protocol/sessions.ts";
import { agentLabel, AgentPicker } from "./AgentPicker.tsx";
import { ArcChoice } from "./ArcChoice.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import type { ArcPickerChoice } from "./ArcPicker.tsx";
import { EpicPicker, type ArcEpicPickerSource } from "./EpicPicker.tsx";
import type { ArcDisplaySettings, ArcSession } from "./types.ts";

export interface ArcTaskListOptions extends TaskListOptions {
    priority?: number;
    place?: string;
    openOnly?: boolean;
    overdue?: boolean;
    createdByMe?: boolean;
    session?: string;
}

export interface ArcProjectChoice {
    value: ProjectRef;
    label: string;
}

interface ArcListSearchProps {
    "aria-label": string;
    placeholder: string;
    value: string;
    onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}

export function ArcListSearch(props: ArcListSearchProps) {
    const desktop = useArcDesktop();
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (!desktop) return;
        const focus = (event: KeyboardEvent) => {
            if (event.key !== "/" || event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented) return;
            if ((event.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable=true],[role=dialog],dialog,[role=menu]")) return;
            if (!field.current?.getClientRects().length) return;
            event.preventDefault();
            field.current.focus();
        };
        document.addEventListener("keydown", focus);
        return () => document.removeEventListener("keydown", focus);
    }, [desktop]);
    const input = <input ref={field} {...props} className={desktop ? undefined : "arc-search"} type="search" />;
    return desktop ? <label className="search-field arc-search"><SearchIcon />{input}<kbd aria-hidden="true">/</kbd></label> : input;
}

export function ArcToolbarMenu({ children, trigger, filterShortcut }: { filterShortcut?: boolean; children: ReactNode; trigger: ReactNode }) {
    const root = useRef<HTMLDetailsElement>(null);
    useEffect(() => {
        const closeOutside = (event: PointerEvent) => {
            if (root.current?.open && !root.current.contains(event.target as Node)) root.current.open = false;
        };
        const shortcut = (event: KeyboardEvent) => {
            const menu = root.current;
            if (!menu || !filterShortcut || event.defaultPrevented || event.key.toLowerCase() !== "f" || event.altKey || event.ctrlKey || event.metaKey) return;
            if (!menu.getClientRects().length || menu.closest("[inert]") || (event.target as HTMLElement)?.closest?.("input, textarea, select, [contenteditable], [role=dialog], dialog, [role=menu]")) return;
            event.preventDefault();
            menu.open = !menu.open;
            (menu.open ? menu.querySelector<HTMLElement>(".arc-filter-field button") : menu.querySelector("summary"))?.focus();
        };
        if (filterShortcut) document.addEventListener("keydown", shortcut);
        document.addEventListener("pointerdown", closeOutside);
        return () => {
            document.removeEventListener("pointerdown", closeOutside);
            document.removeEventListener("keydown", shortcut);
        };
    }, [filterShortcut]);
    return <details ref={root} className="arc-filter-menu" onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
        }
    }}>
        <summary className="ghost-btn">{trigger}</summary>
        <div className="arc-filter-panel">{children}</div>
    </details>;
}

export interface ArcTaskFilterChoices {
    places?: readonly string[];
    projects?: readonly ArcProjectChoice[];
    assignees?: readonly string[];
    sessions?: readonly ArcSession[];
}

export const DEFAULT_ARC_TASK_FILTER: Readonly<ArcTaskListOptions> = {};

export interface ArcSavedTaskFilter {
    name: string;
    filter: ArcTaskListOptions;
    display: ArcDisplaySettings;
}

export type ArcSaveTaskFilter = (name: string, filter: ArcTaskListOptions, display: ArcDisplaySettings) => void | Promise<void>;

export interface ArcTaskFilterTargets {
    board?: { setFilter: (filter: ArcTaskListOptions) => void };
    list?: { setQuery: (filter: ArcTaskListOptions) => void };
}

export function resetArcTaskFilterTargets(filter: ArcTaskListOptions, targets: ArcTaskFilterTargets): void {
    targets.list?.setQuery(filter);
    targets.board?.setFilter(filter);
}

export function snapshotArcTaskFilter(
    name: string,
    filter: ArcTaskListOptions,
    display: ArcDisplaySettings,
): ArcSavedTaskFilter {
    return {
        name: name.trim(),
        filter: { ...filter },
        display: { ...display, properties: [...display.properties] },
    };
}

export function patchArcTaskOptions(current: ArcTaskListOptions, patch: Partial<ArcTaskListOptions>): ArcTaskListOptions {
    const next = { ...current, ...patch };
    for (const key of Object.keys(next) as (keyof ArcTaskListOptions)[]) {
        if (next[key] === undefined) delete next[key];
    }
    return next;
}

function projectValue(value: ProjectRef): string {
    return `${typeof value === "number" ? "number" : "name"}:${value}`;
}

const statuses: readonly [TaskStatus, string][] = [
    ["draft", "Draft"],
    ["needs_breakdown", "Needs breakdown"],
    ["ready", "Ready"],
    ["in_progress", "In progress"],
    ["blocked", "Blocked"],
    ["review", "Review"],
    ["done", "Done"],
    ["failed", "Failed"],
];

const commentKinds: readonly [CommentKind, string][] = [
    ["decided", "Decided"],
    ["accepted", "Accepted"],
    ["sent_back", "Sent back"],
    ["finding", "Finding"],
    ["status", "Status"],
];

export interface ArcTaskFilterSaveFormProps {
    name: string;
    filter: ArcTaskListOptions;
    display: ArcDisplaySettings;
    error?: string;
    onNameChange: (name: string) => void;
    onSave?: ArcSaveTaskFilter;
    onSaved: () => void;
    onUnavailable: () => void;
    onCancel: () => void;
}

export function ArcTaskFilterSaveForm({ name, filter, display, error, onNameChange, onSave, onSaved, onUnavailable, onCancel }: ArcTaskFilterSaveFormProps) {
    const desktop = useArcDesktop();
    const input = useRef<HTMLInputElement>(null);
    const hasCriteria = Object.values(filter).some((value) => typeof value === "string" ? !!value.trim() : value !== undefined && value !== false);
    const [problem, setProblem] = useState<string>();
    const [saving, setSaving] = useState(false);
    return <form className="arc-toolbar" data-arc-save-filter onKeyDown={(event) => {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
        }
    }} onSubmit={async (event) => {
        event.preventDefault();
        if (saving || desktop && !hasCriteria) return;
        if (!name.trim()) {
            setProblem(desktop ? "Enter a search name." : "A filter name is required.");
            input.current?.focus();
            return;
        }
        if (!onSave) {
            onUnavailable();
            return;
        }
        const snapshot = snapshotArcTaskFilter(name, filter, display);
        if (document.activeElement === event.currentTarget.querySelector('button[type="submit"]')) {
            event.currentTarget.querySelector("input")?.focus();
        }
        setProblem(undefined);
        setSaving(true);
        try {
            await onSave(snapshot.name, snapshot.filter, snapshot.display);
            onSaved();
        } catch (cause) {
            setProblem(cause instanceof Error ? cause.message : "Could not save the filter.");
        } finally {
            setSaving(false);
        }
    }}>
        <input ref={input} autoFocus aria-label={desktop ? "Search name" : "Filter name"} value={name}
            placeholder={desktop ? "Search name" : undefined} maxLength={desktop ? 45 : undefined}
            aria-invalid={problem || error ? true : undefined}
            onChange={(event) => { setProblem(undefined); onNameChange(event.target.value); }} />
        <button className="solid-btn" type="submit" disabled={saving || desktop && !hasCriteria}>{desktop ? "Save search" : "Save filter"}</button>
        <button className="ghost-btn" type="button" onClick={onCancel}>Cancel</button>
        {problem || error ? <p role="alert">{problem ?? error}</p> : null}
    </form>;
}

function ScopedEpicPicker(props: React.ComponentProps<typeof EpicPicker>) {
    const scope = useContext(TaskViewNavigationContext)?.scope;
    return <EpicPicker {...props} selectedLabel={props.selectedLabel ?? (scope?.epic === props.value ? scope?.epicName : undefined)} />;
}

function ScopedProjectChoice(props: React.ComponentProps<typeof ArcChoice>) {
    const scope = useContext(TaskViewNavigationContext)?.scope;
    const display = scope && props.value === `number:${scope.project}` ? scope.projectName : props.display;
    return <ArcChoice {...props} display={display} choices={props.choices.map((choice) =>
        choice.value === props.value ? { ...choice, label: display } : choice)} />;
}

export interface ArcTaskFiltersProps {
    filter: ArcTaskListOptions;
    place: string;
    scope?: import("../routes.ts").TaskScope;
    sessionAssignments?: boolean;
    sessions?: readonly SessionRow[];
    saveForm?: ReactNode;
    toolbarStart?: ReactNode;
    toolbarEnd?: ReactNode;
    placePicker?: ReactNode;
    choices?: ArcTaskFilterChoices;
    projectSource?: ArcTaskCreateSource;
    projectName?: string;
    epicName?: string;
    onProjectName?: (name: string) => void;
    epicSource?: ArcEpicPickerSource;
    sessionUnavailable?: boolean;
    staleUnavailable?: boolean;
    onChange: (filter: ArcTaskListOptions) => void;
    onPlaceChange: (place: string) => void;
    onClear: () => void;
    onSave: () => void;
    saveButtonRef?: Ref<HTMLButtonElement>;
    disabledReason?: string;
}

export function ArcTaskFilters({
    filter, place, scope, projectSource, projectName, epicName, onProjectName, placePicker, choices, sessionAssignments, sessions = [], saveForm, toolbarStart, toolbarEnd, epicSource, sessionUnavailable, staleUnavailable, onChange, onPlaceChange, onClear, onSave, saveButtonRef, disabledReason,
}: ArcTaskFiltersProps) {
    const patch = (value: Partial<ArcTaskListOptions>) => onChange(patchArcTaskOptions(filter, value));
    const ProjectChoice = sessionAssignments ? ScopedProjectChoice : ArcChoice;
    const projects = choices?.projects ?? [];
    const selectedProject = filter.project === null ? "none:" : filter.project === undefined ? "" : projectValue(filter.project);
    const selectedAssignee = filter.assignee === null ? "unassigned:" : filter.assignee === undefined ? "" : `name:${filter.assignee}`;
    const selectedCommentKind = filter.commentKind === undefined ? "" : `kind:${filter.commentKind}`;
    const projectChoices: ArcPickerChoice[] = [
        { value: "", label: "Project" },
        { value: "none:", label: "No project" },
        ...(filter.project !== undefined && filter.project !== null
            && !projects.some((project) => projectValue(project.value) === selectedProject)
            ? [{ value: selectedProject, label: String(filter.project) }] : []),
        ...projects.map((project) => ({ value: projectValue(project.value), label: project.label })),
    ];
    const assigneeChoices: ArcPickerChoice[] = [
        { value: "", label: "Assignee" },
        { value: "unassigned:", label: "Unassigned" },
        ...(typeof filter.assignee === "string" && !(choices?.assignees ?? []).includes(filter.assignee)
            ? [{ value: selectedAssignee, label: filter.assignee }] : []),
        ...(choices?.assignees ?? []).map((assignee) => ({ value: `name:${assignee}`, label: assignee })),
    ];
    const sessionChoices: ArcPickerChoice[] = [
        { value: "", label: "Session" },
        ...(filter.session && !(choices?.sessions ?? []).some((session) => session.id === filter.session)
            ? [{ value: filter.session, label: filter.session }] : []),
        ...(choices?.sessions ?? []).map((session) => ({ value: session.id, label: session.title })),
    ];
    const statusChoices: ArcPickerChoice[] = [
        { value: "", label: "Status" },
        ...statuses.map(([value, label]) => ({ value, label })),
    ];
    const priorityChoices: ArcPickerChoice[] = [
        { value: "", label: "Priority" },
        ...(sessionAssignments ? [
            { value: "0", label: "No priority" },
            ...[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: "P" + n })),
            ...(filter.maxPriority ? [{ value: "max:" + filter.maxPriority, label: "P" + filter.maxPriority + " or higher" }] : []),
        ] : [1, 2, 3, 4, 5].map((value) => ({ value: String(value), label: value === 1 ? "P1" : `P${value} or higher` }))),
    ];
    const priorityValue = sessionAssignments && filter.maxPriority ? "max:" + filter.maxPriority : String(filter.priority ?? filter.maxPriority ?? "");
    const commentChoices: ArcPickerChoice[] = [
        { value: "", label: "Comment kind" },
        { value: "kind:", label: "Uncategorized" },
        ...commentKinds.map(([value, label]) => ({ value: `kind:${value}`, label })),
    ];
    const pickerLabel = (options: readonly ArcPickerChoice[], value: string) => options.find((option) => option.value === value)?.label ?? value;
    const search = <ArcListSearch
                placeholder="Search tasks"
                aria-label="Search tasks"
                value={filter.q ?? ""}
                onChange={(event) => patch({ q: event.target.value || undefined })}
            />;
    const storedOn = placePicker ?? ( <span className="arc-select">Stored on <ArcChoice
                label="Stored on"
                value={place}
                display={place || "All"}
                choices={[{ value: "", label: "All" }, ...(choices?.places ?? []).map((value) => ({ value, label: value }))]}
                onChange={onPlaceChange}
            /></span>);
    const field = (name: string, input: ReactNode) => sessionAssignments ? <div className="arc-filter-field" data-field={name}><span>{name}</span>{input}</div> : input;
    const advanced = <div className="arc-filters">
            {(!scope?.project || !sessionAssignments) && field("Project", projectSource && sessionAssignments ? <ArcProjectPicker source={projectSource} filter all={filter.project === undefined}
                value={typeof filter.project === "number" ? { key: filter.project, name: projectName || scope?.projectName || String(filter.project) } : null}
                onAll={() => patch({ project: undefined, epic: undefined })}
                onChange={(project) => { onProjectName?.(project?.name ?? ""); patch({ project: project?.key ?? null, epic: undefined }); }} />
                : <ProjectChoice label="Project" value={selectedProject} display={pickerLabel(projectChoices, selectedProject)} choices={projectChoices}
                onChange={(value) => {
                    const project = projects.find((choice) => projectValue(choice.value) === value);
                    patch({ project: value === "none:" ? null : project?.value ?? (value === selectedProject ? filter.project : undefined) });
                }} />)}
            {epicSource && (!scope?.epic || !sessionAssignments) ? field("Epic", <ScopedEpicPicker selectedLabel={epicName || undefined} project={typeof filter.project === "number" ? filter.project : undefined} source={epicSource} value={filter.epic} filter onChange={(epic) => patch({ epic })} />) : null}
            {field("Status", <ArcChoice label="Status" value={filter.status ?? ""} display={sessionAssignments && !filter.status ? "Any" : pickerLabel(statusChoices, filter.status ?? "")} choices={statusChoices}
                onChange={(value) => patch({ status: (value || undefined) as TaskStatus | undefined })} />)}
            {field("Priority", <ArcChoice label="Priority" value={priorityValue} display={sessionAssignments && !priorityValue ? "Any" : pickerLabel(priorityChoices, priorityValue)} choices={priorityChoices}
                onChange={(value) => { if (!value.startsWith("max:")) patch(sessionAssignments ? { priority: value ? Number(value) : undefined, maxPriority: undefined } : { maxPriority: value ? Number(value) : undefined }); }} />)}
            {field("Agent", sessionAssignments ? <AgentPicker value={filter.assignee} filter onChange={(assignee) => patch({ assignee })} /> : <ArcChoice label="Assignee" value={selectedAssignee} display={pickerLabel(assigneeChoices, selectedAssignee)} choices={assigneeChoices}
                onChange={(value) => patch({ assignee: value === "unassigned:" ? null : value ? value.slice(5) : undefined })} />)}
            {sessionAssignments && field("Stored on", placePicker ?? <ArcChoice label="Stored on" value={place} display={place || "Any"}
                choices={[{ value: "", label: "Any" }, ...(choices?.places ?? []).map((value) => ({ value, label: value }))]} onChange={onPlaceChange} />)}
            {field("Comment kind", <ArcChoice label="Comment kind" value={selectedCommentKind} display={sessionAssignments && !selectedCommentKind ? "Any" : pickerLabel(commentChoices, selectedCommentKind)} choices={commentChoices}
                onChange={(value) => patch({ commentKind: value ? value.slice(5) as CommentKind : undefined })} />)}
            {field("Session", sessionAssignments ? <AgentPicker label="Session" filter value={filter.session} onChange={(session) => patch({ session: session ?? undefined })} /> : <ArcChoice label="Session" value={filter.session ?? ""} display={pickerLabel(sessionChoices, filter.session ?? "")} choices={sessionChoices}
                disabled={sessionUnavailable} onChange={(value) => patch({ session: value || undefined })} />)}
            {field("Topic", <input
                className="arc-topic-filter"
                type="text"
                aria-label="Topic"
                placeholder={sessionAssignments ? "Match a topic" : "Topic"}
                value={filter.topic ?? ""}
                onChange={(event) => patch({ topic: event.target.value || undefined })}
            />)}
        </div>;
    const fields: { key: keyof ArcTaskListOptions; label: string }[] = [
        { key: "project", label: "Project · " + (scope && scope.project === filter.project ? scope.projectName : projectName && filter.project != null ? projectName : pickerLabel(projectChoices, selectedProject)) },
        { key: "epic", label: "Epic · " + (scope && scope.epic === filter.epic ? scope.epicName : epicName || filter.epic || "No epic") },
        { key: "status", label: "Status · " + pickerLabel(statusChoices, filter.status ?? "") },
        { key: "priority", label: "Priority · " + pickerLabel(priorityChoices, priorityValue) },
        { key: "maxPriority", label: pickerLabel(priorityChoices, String(filter.maxPriority ?? "")) },
        { key: "assignee", label: "Agent · " + (filter.assignee ? agentLabel(filter.assignee, sessions) : "Unassigned") },
        { key: "commentKind", label: "Comment kind · " + pickerLabel(commentChoices, selectedCommentKind) },
        { key: "session", label: "Session · " + (sessionAssignments && filter.session ? agentLabel(filter.session, sessions) : pickerLabel(sessionChoices, filter.session ?? "")) },
        { key: "topic", label: "Topic · " + filter.topic },
    ];
    const activeFields = fields.filter(({ key }) => filter[key] !== undefined);
    const hasFilters = Boolean(place || activeFields.length || filter.openOnly || filter.overdue || filter.createdByMe || filter.staleAfterMs !== undefined);
    const controls = <>
        {sessionAssignments ? <div className="arc-work-toolbar">
            {toolbarStart}{search}
            <div className="arc-task-toolbar-actions"><ArcToolbarMenu filterShortcut trigger={<><FilterIcon /> Filter{(activeFields.length > 0 || place) && <span>{activeFields.length + (place ? 1 : 0)}</span>}</>}><header className="arc-heading"><h3>Filter tasks</h3>
                <button type="button" className="ghost-btn" aria-label="Clear advanced filters" disabled={!activeFields.length && !place}
                    onClick={() => { onPlaceChange(""); onChange({ q: filter.q, openOnly: filter.openOnly, overdue: filter.overdue, createdByMe: filter.createdByMe, staleAfterMs: filter.staleAfterMs }); }}>Clear</button>
            </header>{advanced}</ArcToolbarMenu>
            {toolbarEnd}</div>
        </div> : <><div className="arc-toolbar">{search}{!placePicker && storedOn}</div>{advanced}</>}
        <div className="arc-toggles">
            <button
                className="filter-pill"
                type="button"
                aria-pressed={filter.openOnly === true}
                onClick={() => patch({ openOnly: filter.openOnly ? undefined : true })}
            >
                Open only
            </button>
            <button
                className="filter-pill"
                type="button"
                aria-pressed={filter.overdue === true}
                onClick={() => patch({ overdue: filter.overdue ? undefined : true })}
            >
                Overdue
            </button>
            <button
                className="filter-pill"
                type="button"
                disabled={staleUnavailable}
                aria-pressed={filter.staleAfterMs !== undefined}
                onClick={() => patch({ staleAfterMs: filter.staleAfterMs === undefined ? ARC_STALE_AFTER_MS : undefined })}
            >
                Stale
            </button>
            <button
                className="filter-pill"
                type="button"
                aria-pressed={filter.createdByMe === true}
                onClick={() => patch({ createdByMe: filter.createdByMe ? undefined : true })}
            >
                Created by me
            </button>
            <button className="ghost-btn" type="button" disabled={sessionAssignments && !hasFilters} onClick={onClear}>Clear</button>
            <button ref={saveButtonRef} className="ghost-btn" type="button" disabled={sessionAssignments && !hasFilters && !filter.q?.trim()} onClick={onSave}>Save</button>
            {sessionAssignments && <div className="arc-storage-filter">{storedOn}</div>}
        </div>
        {saveForm}
        {sessionAssignments && (activeFields.length > 0 || place) && <div className="arc-applied-filters" aria-label="Applied filters">
            {place && <button className="filter-pill" type="button" aria-label="Remove Stored on filter" onClick={() => onPlaceChange("")}>Stored on · {place} ×</button>}
            {activeFields.map(({ key, label }) => <button className="filter-pill" type="button" key={key} aria-label={`Remove filter ${label}`}
                onClick={() => patch({ [key]: undefined })}>{label} ×</button>)}
        </div>}
    </>;
    return <>{!sessionAssignments && placePicker}{disabledReason === undefined ? controls : <fieldset className="arc-filter-disabled" disabled title={disabledReason}>{controls}</fieldset>}</>;
}
