import { useRef, useState } from "react";

import type { HealthWarning, LaterTask } from "../../../../../../packages/arc/src/health/report-types.ts";
import { ClockIcon, WarningIcon } from "../../../components/Icons.tsx";
import { holdingTasks } from "./home-lists.ts";
import { visibleWarnings } from "./section-counts.ts";
import type { HomeSectionProps } from "./section-props.ts";
import { ShortList } from "./ShortList.tsx";
import { SnoozeDialog } from "./SnoozeDialog.tsx";
import { TaskIdLinks } from "./TaskIdLinks.tsx";
import { useRowFocus } from "./row-focus.ts";
import { WriteNotice } from "./WriteNotice.tsx";

type WarningItem =
    | { readonly key: string; readonly holding: LaterTask }
    | { readonly key: string; readonly warning: HealthWarning };

const LIST = "warnings";

export function WarningsSection({ report, marks, later, now, openTask, writes }: HomeSectionProps) {
    const root = useRef<HTMLDivElement>(null);
    const { shown } = visibleWarnings(report, marks, now);
    const items: WarningItem[] = [...holdingTasks(later).map(holdingItem), ...shown.map(warningItem)];
    const leaving = useRowFocus(root, LIST, items.map((item) => item.key));
    const renderItem = (item: WarningItem) => ("holding" in item
        ? <HoldingRow later={item.holding} disabled={writes.busy} openTask={openTask}
            onRestore={() => leaving(item.key, writes.clearMark("warnings", "task", item.holding.taskId))} />
        : <WarningRow warning={item.warning} disabled={writes.busy} openTask={openTask}
            onSnooze={(until) => leaving(item.key, writes.setMark("warnings", "warning", item.warning.key, until))} />);
    return (
        <div className="arc-home-content" ref={root}>
            {items.length === 0 ? <p className="arc-home-muted">No warnings.</p> : <ShortList items={items} keyOf={(item) => item.key} renderItem={renderItem} />}
            <WriteNotice section="warnings" writes={writes} />
        </div>
    );
}

function holdingItem(later: LaterTask): WarningItem {
    return { key: `holding:${later.taskId}`, holding: later };
}

function warningItem(warning: HealthWarning): WarningItem {
    return { key: `warning:${warning.key}`, warning };
}

function moreText(count: number): string | null {
    return count > 0 ? `and ${count} more ${count === 1 ? "task" : "tasks"}` : null;
}

// Warnings carry no severity in the report, so every warning takes the same warm tint.
function WarningRow({ warning, disabled, openTask, onSnooze }: {
    warning: HealthWarning;
    disabled: boolean;
    openTask: (id: string) => void;
    onSnooze(until: string | null): void;
}) {
    const [snoozing, setSnoozing] = useState(false);
    const more = moreText(warning.moreTasks);
    const origin = warning.basis === "inferred" ? "Inferred, not recorded in Arc" : undefined;
    return (
        <div className="arc-home-row" data-row-list={LIST}>
            <span className="arc-home-round-icon" data-severity="warning" aria-hidden="true" title={origin}><WarningIcon /></span>
            <div className="arc-home-row-text">
                <h3 className="arc-home-title">{warning.title}</h3>
                {origin !== undefined && <span className="arc-visually-hidden">{origin}</span>}
                <p className="arc-home-desc">{warning.explanation}</p>
                <p className="arc-home-ids-line">
                    <TaskIdLinks ids={warning.taskIds} openTask={openTask} />
                    {more !== null && <span className="arc-home-muted">{more}</span>}
                </p>
            </div>
            <button type="button" className="arc-home-icon-btn" data-row-action disabled={disabled}
                aria-label={`Snooze "${warning.title}"`} onClick={() => setSnoozing(true)}>
                <ClockIcon />
            </button>
            {snoozing && <SnoozeDialog kind="warning" title={warning.title} disabled={disabled}
                cancel={() => setSnoozing(false)}
                pick={(until) => { setSnoozing(false); onSnooze(until); }} />}
        </div>
    );
}

// A set-aside task holding up open work has no snooze: hiding it would hide what it holds up.
function HoldingRow({ later, disabled, openTask, onRestore }: {
    later: LaterTask;
    disabled: boolean;
    openTask: (id: string) => void;
    onRestore(): void;
}) {
    const waiting = later.waiting.length + later.moreWaiting;
    const count = waiting === 1 ? "1 open task waits on it." : `${waiting} open tasks wait on it.`;
    const more = moreText(later.moreWaiting);
    return (
        <div className="arc-home-row" data-row-list={LIST}>
            <span className="arc-home-round-icon" data-severity="warning" aria-hidden="true"><WarningIcon /></span>
            <div className="arc-home-row-text">
                <h3 className="arc-home-title">A task set aside is holding up other work</h3>
                <p className="arc-home-desc">{`"${later.title}" is set aside. ${count}`}</p>
                <p className="arc-home-ids-line">
                    <TaskIdLinks ids={[later.taskId, ...later.waiting]} openTask={openTask} />
                    {more !== null && <span className="arc-home-muted">{more}</span>}
                </p>
            </div>
            <button type="button" className="arc-home-outline-btn arc-home-restore" data-row-action disabled={disabled}
                aria-label={`Restore "${later.title}"`} onClick={onRestore}>Restore</button>
        </div>
    );
}
