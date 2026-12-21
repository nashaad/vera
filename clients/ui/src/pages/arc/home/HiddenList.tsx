import { useId, useRef, useState } from "react";

import type { LaterTask } from "../../../../../../packages/arc/src/health/report-types.ts";
import { ChevronDownIcon, ClockIcon } from "../../../components/Icons.tsx";
import { useRowFocus } from "./row-focus.ts";
import { ShortList } from "./ShortList.tsx";
import type { SnoozedCard } from "./things-to-do.ts";
import type { HomeWrites } from "./use-home-writes.ts";
import { WriteNotice } from "./WriteNotice.tsx";

const LIST = "hidden";

export interface HiddenListProps {
    readonly later: readonly LaterTask[];
    readonly snoozed: readonly SnoozedCard[];
    readonly writes: HomeWrites;
    openTask(id: string): void;
}

type HiddenRow =
    | { readonly kind: "task"; readonly key: string; readonly task: LaterTask }
    | { readonly kind: "card"; readonly key: string; readonly item: SnoozedCard };

export function HiddenList({ later, snoozed, writes, openTask }: HiddenListProps) {
    const root = useRef<HTMLDivElement>(null);
    const listId = useId();
    const [open, setOpen] = useState(false);
    const rows = hiddenRows(later, snoozed);
    const leaving = useRowFocus(root, LIST, rows.map((row) => row.key));
    // The empty element stays, so focus can leave the last restored row for a section heading.
    if (rows.length === 0) return <div ref={root} />;

    return <div className="arc-home-hidden" ref={root}>
        <button type="button" className="arc-home-hidden-toggle" aria-expanded={open} aria-controls={listId}
            onClick={() => setOpen(!open)}>
            {`${rows.length} hidden`}
            <ChevronDownIcon className={open ? "arc-home-chevron open" : "arc-home-chevron"} />
        </button>
        <div id={listId} hidden={!open}>
            {open ? <ShortList items={rows} keyOf={(row) => row.key}
                renderItem={(row) => <HiddenItem row={row} disabled={writes.busy} openTask={openTask}
                    onRestore={() => leaving(row.key, restore(row, writes))} />} /> : null}
        </div>
        <WriteNotice place="hidden" writes={writes} />
    </div>;
}

function hiddenRows(later: readonly LaterTask[], snoozed: readonly SnoozedCard[]): HiddenRow[] {
    const tasks: HiddenRow[] = later.map((task) => ({ kind: "task", key: `task:${task.taskId}`, task }));
    const cards: HiddenRow[] = snoozed.map((item) => ({ kind: "card", key: `card:${item.card.key}`, item }));
    return [...tasks, ...cards];
}

function restore(row: HiddenRow, writes: HomeWrites): Promise<boolean> {
    if (row.kind === "task") return writes.clearMark("hidden", "task", [row.task.taskId]);
    return writes.clearMark("hidden", "warning", row.item.card.warningKeys);
}

function HiddenItem({ row, disabled, openTask, onRestore }: {
    readonly row: HiddenRow;
    readonly disabled: boolean;
    openTask(id: string): void;
    onRestore(): void;
}) {
    const { title, reason, lead, until } = rowDetails(row);
    const reasonId = useId();
    const meta = lead === null ? returnText(until) : `${lead} · ${returnText(until)}`;
    return <div className="arc-home-hidden-row" data-row-list={LIST}>
        <ClockIcon className="arc-home-hidden-icon" />
        <div className="arc-home-hidden-text">
            {lead === null
                ? <span className="arc-home-hidden-title">{title}</span>
                : <button type="button" className="arc-home-hidden-open" onClick={() => openTask(lead)}>{title}</button>}
            {reason === null ? null : <small id={reasonId} className="arc-home-hidden-meta">{reason}</small>}
            <small className="arc-home-hidden-meta">{meta}</small>
        </div>
        <button type="button" className="session-button" data-row-action disabled={disabled} aria-label={`Restore ${title}`}
            aria-describedby={reason === null ? undefined : reasonId} onClick={onRestore}>Restore</button>
    </div>;
}

interface RowDetails {
    readonly title: string;
    // Why the card was in Things to do. A set-aside task and a card can lead with the same title.
    readonly reason: string | null;
    // The task the title opens. Null for a card whose finding names no task.
    readonly lead: string | null;
    readonly until: string | null;
}

function rowDetails(row: HiddenRow): RowDetails {
    if (row.kind === "task") return { title: row.task.title, reason: null, lead: row.task.taskId, until: row.task.until };
    const { title, reasons, lead } = row.item.card;
    return { title, reason: reasons[0] ?? null, lead, until: row.item.until };
}

// A held snooze with an end shows its day. Without one it waits for a restore.
function returnText(until: string | null): string {
    if (until === null) return "Until restored";
    const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(until));
    return `Returns ${day}`;
}
