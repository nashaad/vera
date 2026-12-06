import { useEffect, useMemo, useSyncExternalStore } from "react";

import { ArcChoice } from "./ArcChoice.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import type { ArcTaskCreateSource } from "./create-source.ts";
import { ProjectPickerController, type ArcProjectPickerChoice, type ProjectPickerState } from "./project-picker-controller.ts";
import type { ArcRequestBudget } from "./request-budget.ts";

export type { ArcProjectPickerChoice } from "./project-picker-controller.ts";

export interface ArcProjectPickerProps {
    source: Pick<ArcTaskCreateSource, "listProjects">;
    value: ArcProjectPickerChoice | null;
    onChange: (value: ArcProjectPickerChoice | null) => void;
    defaultProject?: boolean;
    filter?: boolean;
    onAll?: () => void;
    all?: boolean;
    onlyProjects?: boolean;
    budget?: ArcRequestBudget;
    disabled?: boolean;
}

interface ProjectPickerViewProps {
    state: ProjectPickerState;
    value: ArcProjectPickerChoice | null;
    onChange: (value: ArcProjectPickerChoice | null) => void;
    onBack: () => void;
    onNext: () => void;
    onRetry: () => void;
    disabled?: boolean;
    desktop?: boolean;
    defaultProject?: boolean;
    filter?: boolean;
    onAll?: () => void;
    all?: boolean;
    onlyProjects?: boolean;
}

export function ProjectPickerView({ state, value, onChange, onBack, onNext, onRetry, disabled, desktop, defaultProject, filter, onAll, all, onlyProjects }: ProjectPickerViewProps) {
    const selectedOutsidePage = value !== null && !state.projects.some((project) => project.key === value.key);
    if (desktop) {
        const choices = [...(filter ? [{ value: "all", label: "All projects" }] : []), ...(onlyProjects ? [] : [{ value: "", label: filter ? "No project" : defaultProject ? "Default project (Personal)" : "None" }])];
        if (selectedOutsidePage && value !== null) choices.push({ value: String(value.key), label: value.name });
        choices.push(...state.projects.map((project) => ({ value: String(project.key), label: project.name })));
        return <div className="arc-create-field">
            {!filter && <span>Project</span>}
            <ArcChoice label="Project" accessibleLabel={onlyProjects ? `Project: ${all ? "All projects" : value?.name ?? ""}` : undefined} title={onlyProjects ? value?.name : undefined} value={all ? "all" : value === null ? "" : String(value.key)} display={all ? onlyProjects ? "All projects" : "Any" : value?.name ?? (filter ? "No project" : defaultProject ? "Personal" : "None")}
                choices={choices} disabled={disabled} placementKey={`${state.cursor}:${state.projects.length}:${state.loading}:${Boolean(state.error)}`}
                onChange={(key) => {
                    if (key === "all") onAll?.();
                    else if (key === "") onChange(null);
                    else {
                        const project = state.projects.find((item) => String(item.key) === key);
                        if (project) onChange(project);
                    }
                }}
                footer={<>
                    {state.loading ? <span className="arc-meta" role="status">Loading projects...</span> : null}
                    {state.error ? <span className="arc-meta" role="alert">{state.error} <button type="button" role="menuitem" className="ghost-btn" tabIndex={-1} disabled={disabled} onClick={onRetry}>Retry</button></span> : null}
                    {state.backCount > 0 || state.nextCursor !== null ? <div className="arc-board-pagination">
                        <button type="button" role="menuitem" className="ghost-btn" tabIndex={-1} disabled={disabled || state.loading || state.backCount === 0} onClick={(event) => {
                            event.currentTarget.closest('[role="menu"]')?.querySelector<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)')?.focus();
                            onBack();
                        }}>Back</button>
                        <button type="button" role="menuitem" className="ghost-btn" tabIndex={-1} disabled={disabled || state.loading || state.nextCursor === null} onClick={(event) => {
                            event.currentTarget.closest('[role="menu"]')?.querySelector<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)')?.focus();
                            onNext();
                        }}>Next</button>
                    </div> : null}
                </>} />
        </div>;
    }
    return <div>
        <label>
            Project
            <select
                value={value === null ? "" : String(value.key)}
                disabled={disabled}
                onChange={(event) => {
                    const key = event.target.value;
                    if (key === "") {
                        onChange(null);
                        return;
                    }
                    const project = state.projects.find((item) => String(item.key) === key);
                    if (project) {
                        onChange(project);
                    }
                }}
            >
                <option value="">None</option>
                {selectedOutsidePage && value !== null ? <option value={String(value.key)}>
                    {value.name}
                </option> : null}
                {state.projects.map((project) => <option key={project.key} value={String(project.key)}>
                    {project.name}
                </option>)}
            </select>
        </label>
        <button
            type="button"
            disabled={disabled || state.loading || state.backCount === 0}
            onClick={onBack}
        >
            Back
        </button>
        <button
            type="button"
            disabled={disabled || state.loading || state.nextCursor === null}
            onClick={onNext}
        >
            Next
        </button>
        {state.loading ? <span role="status">Loading projects...</span> : null}
        {state.error ? <span role="alert">
            {state.error} <button type="button" disabled={disabled} onClick={onRetry}>Retry</button>
        </span> : null}
    </div>;
}

export function ArcProjectPicker({ source, value, onChange, budget, disabled, defaultProject, filter, all, onAll, onlyProjects }: ArcProjectPickerProps) {
    const desktop = useArcDesktop();
    const controller = useMemo(() => new ProjectPickerController({ source, budget }), [source, budget]);
    const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
    useEffect(() => {
        controller.start();
        return () => controller.stop();
    }, [controller]);
    return <ProjectPickerView
        state={state}
        desktop={desktop} defaultProject={defaultProject} filter={filter} all={all} onAll={onAll} onlyProjects={onlyProjects}
        value={value}
        onChange={onChange}
        onBack={() => controller.previous()}
        onNext={() => controller.next()}
        onRetry={() => controller.retry()}
        disabled={disabled}
    />;
}
