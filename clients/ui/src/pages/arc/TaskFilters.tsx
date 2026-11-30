import { useState, type ChangeEvent, type ReactNode, type Ref } from "react";
import type { CommentKind, ProjectRef, TaskListOptions, TaskStatus } from "../../../../../packages/arc/src/types.ts";
import { SearchIcon } from "../../components/Icons.tsx";
import { ARC_STALE_AFTER_MS } from "../../state/frameBudget.ts";
import { ArcChoice } from "./ArcChoice.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import type { ArcPickerChoice } from "./ArcPicker.tsx";
import { EpicPicker, type ArcEpicPickerSource } from "./EpicPicker.tsx";
import type { ArcDisplaySettings, ArcSession } from "./types.ts";

export interface ArcTaskListOptions extends TaskListOptions {
    openOnly?: boolean;
    overdue?: boolean;
    createdByMe?: boolean;
    session?: string;
}

export interface ArcProjectChoice {
    value: ProjectRef;
    label: string;
}

interface ArcTaskSearchProps {
    "aria-label": string;
    placeholder: string;
    value: string;
    onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}

function ArcTaskSearch(props: ArcTaskSearchProps) {
    const desktop = useArcDesktop();
    const input = <input {...props} className={desktop ? undefined : "arc-search"} type="search" />;
    return desktop ? <label className="search-field arc-search"><SearchIcon />{input}</label> : input;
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
        if (saving) return;
        if (!name.trim()) {
            setProblem("A filter name is required.");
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
        <input autoFocus aria-label="Filter name" value={name} onChange={(event) => { setProblem(undefined); onNameChange(event.target.value); }} />
        <button className="solid-btn" type="submit" disabled={saving}>Save filter</button>
        <button className="ghost-btn" type="button" onClick={onCancel}>Cancel</button>
        {problem || error ? <p role="alert">{problem ?? error}</p> : null}
    </form>;
}

export interface ArcTaskFiltersProps {
    filter: ArcTaskListOptions;
    place: string;
    placePicker?: ReactNode;
    choices?: ArcTaskFilterChoices;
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
    filter, place, placePicker, choices, epicSource, sessionUnavailable, staleUnavailable, onChange, onPlaceChange, onClear, onSave, saveButtonRef, disabledReason,
}: ArcTaskFiltersProps) {
    const patch = (value: Partial<ArcTaskListOptions>) => onChange(patchArcTaskOptions(filter, value));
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
        ...[1, 2, 3, 4, 5].map((value) => ({ value: String(value), label: value === 1 ? "P1" : `P${value} or higher` })),
    ];
    const commentChoices: ArcPickerChoice[] = [
        { value: "", label: "Comment kind" },
        { value: "kind:", label: "Uncategorized" },
        ...commentKinds.map(([value, label]) => ({ value: `kind:${value}`, label })),
    ];
    const pickerLabel = (options: readonly ArcPickerChoice[], value: string) => options.find((option) => option.value === value)?.label ?? value;
    const controls = <>
        <div className="arc-toolbar">
            <ArcTaskSearch
                placeholder="Search tasks"
                aria-label="Search tasks"
                value={filter.q ?? ""}
                onChange={(event) => patch({ q: event.target.value || undefined })}
            />
            {placePicker === undefined ? <span className="arc-select">Stored on <ArcChoice
                label="Stored on"
                value={place}
                display={place || "All"}
                choices={[{ value: "", label: "All" }, ...(choices?.places ?? []).map((value) => ({ value, label: value }))]}
                onChange={onPlaceChange}
            /></span> : null}
        </div>
        <div className="arc-filters">
            <ArcChoice label="Project" value={selectedProject} display={pickerLabel(projectChoices, selectedProject)} choices={projectChoices}
                onChange={(value) => {
                    const project = projects.find((choice) => projectValue(choice.value) === value);
                    patch({ project: value === "none:" ? null : project?.value ?? (value === selectedProject ? filter.project : undefined) });
                }} />
            {epicSource ? <EpicPicker source={epicSource} value={filter.epic} filter onChange={(epic) => patch({ epic })} /> : null}
            <ArcChoice label="Status" value={filter.status ?? ""} display={pickerLabel(statusChoices, filter.status ?? "")} choices={statusChoices}
                onChange={(value) => patch({ status: (value || undefined) as TaskStatus | undefined })} />
            <ArcChoice label="Priority" value={String(filter.maxPriority ?? "")} display={pickerLabel(priorityChoices, String(filter.maxPriority ?? ""))} choices={priorityChoices}
                onChange={(value) => patch({ maxPriority: value ? Number(value) : undefined })} />
            <ArcChoice label="Assignee" value={selectedAssignee} display={pickerLabel(assigneeChoices, selectedAssignee)} choices={assigneeChoices}
                onChange={(value) => patch({ assignee: value === "unassigned:" ? null : value ? value.slice(5) : undefined })} />
            <ArcChoice label="Comment kind" value={selectedCommentKind} display={pickerLabel(commentChoices, selectedCommentKind)} choices={commentChoices}
                onChange={(value) => patch({ commentKind: value ? value.slice(5) as CommentKind : undefined })} />
            <ArcChoice label="Session" value={filter.session ?? ""} display={pickerLabel(sessionChoices, filter.session ?? "")} choices={sessionChoices}
                disabled={sessionUnavailable} onChange={(value) => patch({ session: value || undefined })} />
            <input
                className="arc-topic-filter"
                type="text"
                aria-label="Topic"
                placeholder="Topic"
                value={filter.topic ?? ""}
                onChange={(event) => patch({ topic: event.target.value || undefined })}
            />
        </div>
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
            <button className="ghost-btn" type="button" onClick={onClear}>Clear</button>
            <button ref={saveButtonRef} className="ghost-btn" type="button" onClick={onSave}>Save</button>
        </div>
    </>;
    return <>{placePicker}{disabledReason === undefined ? controls : <fieldset className="arc-filter-disabled" disabled title={disabledReason}>{controls}</fieldset>}</>;
}
