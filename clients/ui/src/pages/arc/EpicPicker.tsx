import { useMemo, useState } from "react";

import type { ArcEpicSummary, EpicListOptions, EpicRef, Page } from "../../../../../packages/arc/src/types.ts";
import { ArcPicker, type ArcPickerChoice } from "./ArcPicker.tsx";
import { sameArcError, sameArcPage, useArcList, useArcPageVisibility } from "./live-controls.tsx";
import { ArcPageController, type ArcPageVisibility } from "./page-controller.ts";

export interface ArcEpicPickerSource {
    listEpics(options?: EpicListOptions, signal?: AbortSignal): Promise<Page<ArcEpicSummary>>;
}

interface EpicPickerProps {
    source: ArcEpicPickerSource;
    value: EpicRef | null | undefined;
    project?: number;
    selectedLabel?: string | null;
    onChange: (value: EpicRef | null | undefined) => void;
    filter?: boolean;
    disabled?: boolean;
    title?: string;
}

export function EpicPicker(props: EpicPickerProps) {
    const visibility = useArcPageVisibility();
    if (!visibility) return <button type="button" className="filter-pill" aria-label="Epic" disabled title={props.title}>Epic</button>;
    return <VisibleEpicPicker {...props} visibility={visibility} />;
}

function VisibleEpicPicker({ source, project, value, selectedLabel, onChange, filter, disabled, title, visibility }: EpicPickerProps & { visibility: ArcPageVisibility }) {
    const [open, setOpen] = useState(false);
    const controller = useMemo(() => new ArcPageController<ArcEpicSummary, null>({
        query: null,
        fetch: ({ cursor, limit, signal }) => source.listEpics({ cursor, limit, ...(project == null ? {} : { project }) }, signal),
        samePage: sameArcPage,
        sameError: sameArcError,
        visibility,
    }), [source, project, visibility]);
    const state = useArcList(controller, open);
    const [lastSelected, setLastSelected] = useState<ArcEpicSummary>();
    const items = state.page?.items ?? [];
    const current = items.find((item) => item.key === value);
    const chosen = current ?? (lastSelected?.key === value ? lastSelected : undefined);
    const fullName = chosen && `${chosen.name} (${chosen.projectName})`;
    const label = value === undefined ? (filter ? "Any" : "Epic") : value === null ? "No epic"
        : selectedLabel ?? (filter ? chosen?.name : fullName) ?? String(value);
    const selected = value === undefined ? "all" : value === null ? "none" : `epic:${value}`;
    const choices: ArcPickerChoice[] = [];
    if (filter) choices.push({ value: "all", label: "All epics" });
    choices.push({ value: "none", label: "No epic" });
    if (value != null && !current) choices.push({ value: selected, label: fullName ?? label });
    for (const epic of items) choices.push({ value: `epic:${epic.key}`, label: `${epic.name} (${epic.projectName})` });

    return <ArcPicker label="Epic" value={selected} selected={value !== undefined} display={label} choices={choices} disabled={disabled} title={title ?? fullName ?? label}
        placementKey={`${state.cursor}:${items.length}:${state.loading}:${Boolean(state.error)}`} onOpenChange={setOpen}
        onChange={(next) => {
            if (next === "all") onChange(undefined);
            else if (next === "none") onChange(null);
            else {
                const epic = items.find((item) => `epic:${item.key}` === next);
                if (epic) setLastSelected(epic);
                onChange(epic?.key ?? value);
            }
        }} footer={<>
            {state.loading ? <span className="arc-meta" role="status">Loading epics...</span> : null}
            {state.error ? <span className="arc-meta" role="alert">Epics could not be loaded. <button type="button" role="menuitem" className="ghost-btn" tabIndex={-1} onClick={() => controller.refreshNow()}>Retry</button></span> : null}
            {state.page && (state.backCount > 0 || state.page.nextCursor !== null) ? <div className="arc-board-pagination">
                <button type="button" role="menuitem" className="ghost-btn" tabIndex={-1} aria-label="Previous epic choices" disabled={state.loading || state.backCount === 0} onClick={(event) => {
                    event.currentTarget.closest('[role="menu"]')?.querySelector<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)')?.focus();
                    controller.previous();
                }}>Back</button>
                <button type="button" role="menuitem" className="ghost-btn" tabIndex={-1} aria-label="Next epic choices" disabled={state.loading || state.page.nextCursor === null} onClick={(event) => {
                    event.currentTarget.closest('[role="menu"]')?.querySelector<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)')?.focus();
                    controller.next();
                }}>Next</button>
            </div> : null}
        </>} />;
}
