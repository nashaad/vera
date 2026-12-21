import { useRef, useState } from "react";

import type { LaterTask } from "../../../../../../packages/arc/src/health/report-types.ts";
import { ClockIcon, WarningIcon } from "../../../components/Icons.tsx";
import { useRowFocus } from "./row-focus.ts";
import type { SnoozedWarning } from "./section-counts.ts";
import type { HomeWrites } from "./use-home-writes.ts";
import { WriteNotice } from "./WriteNotice.tsx";

type Filter = "all" | "tasks" | "warnings";

const FILTERS: ReadonlyArray<readonly [Filter, string]> = [
    ["all", "All"],
    ["tasks", "Tasks"],
    ["warnings", "Warnings"],
];

const LIST = "later";

export interface LaterViewProps {
    readonly later: readonly LaterTask[];
    readonly snoozed: readonly SnoozedWarning[];
    readonly writes: HomeWrites;
    openTask(id: string): void;
}

type LaterRow =
    | { readonly kind: "task"; readonly key: string; readonly task: LaterTask }
    | { readonly kind: "warning"; readonly key: string; readonly item: SnoozedWarning };

export function LaterView({ later, snoozed, writes, openTask }: LaterViewProps) {
    const root = useRef<HTMLDivElement>(null);
    const [filter, setFilter] = useState<Filter>("all");
    const rows = laterRows(later, snoozed).filter((row) => matches(filter, row));
    const leaving = useRowFocus(root, LIST, rows.map((row) => row.key));

    return <div className="arc-home-later" ref={root}>
        <div className="arc-home-later-head">
            <p className="arc-home-desc">Restore anything here early. Priorities and links stay intact.</p>
            <div className="arc-home-filters" role="group" aria-label="Filter">
                {FILTERS.map(([value, label]) => <button key={value} type="button" className="arc-home-filter"
                    aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
            </div>
        </div>
        {rows.length === 0 ? <p className="arc-home-muted">Nothing is set aside.</p> : <ul className="arc-home-later-list">
            {rows.map((row) => <LaterItem key={row.key} row={row} disabled={writes.busy} openTask={openTask}
                onRestore={() => leaving(row.key, restore(row, writes))} />)}
        </ul>}
        <WriteNotice section="suggested" writes={writes} />
        <WriteNotice section="warnings" writes={writes} />
    </div>;
}

function laterRows(later: readonly LaterTask[], snoozed: readonly SnoozedWarning[]): LaterRow[] {
    const tasks: LaterRow[] = later.map((task) => ({ kind: "task", key: `task:${task.taskId}`, task }));
    const warnings: LaterRow[] = snoozed.map((item) => ({ kind: "warning", key: `warning:${item.warning.key}`, item }));
    return [...tasks, ...warnings];
}

function matches(filter: Filter, row: LaterRow): boolean {
    if (filter === "all") return true;
    return filter === "tasks" ? row.kind === "task" : row.kind === "warning";
}

function restore(row: LaterRow, writes: HomeWrites): Promise<boolean> {
    if (row.kind === "task") return writes.clearMark("suggested", "task", row.task.taskId);
    return writes.clearMark("warnings", "warning", row.item.warning.key);
}

function LaterItem({ row, disabled, openTask, onRestore }: {
    readonly row: LaterRow;
    readonly disabled: boolean;
    openTask(id: string): void;
    onRestore(): void;
}) {
    const isTask = row.kind === "task";
    const title = isTask ? row.task.title : row.item.warning.title;
    const until = isTask ? row.task.until : row.item.until;
    const meta = isTask ? `${row.task.taskId} · ${returnText(until)}` : `Warning · ${returnText(until)}`;
    return <li className="arc-home-later-row" data-row-list={LIST}>
        {isTask ? <ClockIcon className="arc-home-later-icon" /> : <WarningIcon className="arc-home-later-icon" />}
        <div className="arc-home-later-text">
            {isTask
                ? <button type="button" className="arc-home-later-open" onClick={() => openTask(row.task.taskId)}>{title}</button>
                : <span className="arc-home-later-title">{title}</span>}
            <small className="arc-home-later-meta">{meta}</small>
        </div>
        <button type="button" className="session-button" data-row-action disabled={disabled} aria-label={`Restore ${title}`} onClick={onRestore}>Restore</button>
    </li>;
}

// A held snooze with an end shows its day. Without one it waits for a restore.
function returnText(until: string | null): string {
    if (until === null) return "Until restored";
    const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(until));
    return `Returns ${day}`;
}
