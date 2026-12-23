import { useState } from "react";

import type { UnratedTask } from "../../../../../../packages/arc/src/health/report-types.ts";
import { OverlaySheet } from "../../../overlays/OverlaySheet.tsx";
import { ApproveButtons, HighPriorityList } from "./ApproveRatings.tsx";
import { useReturnFocus } from "./dialog-focus.ts";
import type { RateableProposal } from "./home-lists.ts";

type Priority = 1 | 2 | 3 | 4 | 5;

export interface Rating {
    readonly taskId: string;
    readonly priority: Priority;
}

export interface TriageDialogProps {
    readonly unrated: readonly UnratedTask[];
    // How many open tasks have no priority. The list can hold fewer.
    readonly total: number;
    readonly proposals: readonly RateableProposal[];
    readonly disabled: boolean;
    cancel(): void;
    apply(ratings: readonly Rating[]): void;
}

interface RowPick {
    readonly checked: boolean;
    readonly priority: Priority | null;
}

interface TriageRow {
    readonly taskId: string;
    readonly title: string;
    readonly reason: string | undefined;
    readonly pick: RowPick;
}

const PRIORITIES: readonly Priority[] = [1, 2, 3, 4, 5];
// Proposals for P3 to P5 start checked. P1 and P2 start unchecked, so they need a deliberate tick.
const CHECKED_FROM = 3;

export function TriageDialog({ unrated, total, proposals, disabled, cancel, apply }: TriageDialogProps) {
    useReturnFocus();
    const [picks, setPicks] = useState<Readonly<Record<string, RowPick>>>(() => startingPicks(unrated, proposals));
    const [confirming, setConfirming] = useState(false);
    const rows = triageRows(unrated, proposals, picks);
    const ratings = chosenRatings(rows);
    const high = ratings.filter((rating) => rating.priority < CHECKED_FROM).map((rating) => ({
        taskId: rating.taskId,
        title: rows.find((row) => row.taskId === rating.taskId)?.title ?? rating.taskId,
        priority: rating.priority,
    }));

    const change = (taskId: string, next: Partial<RowPick>) => {
        setPicks((current) => ({ ...current, [taskId]: { ...current[taskId], ...next } as RowPick }));
    };
    const applySelected = () => {
        if (high.length > 0) setConfirming(true);
        else apply(ratings);
    };

    if (confirming) {
        return <OverlaySheet title="Approve high priority?" name="arc-triage" className="arc-home-sheet" onClose={() => setConfirming(false)} foot={<ApproveButtons items={high}
            disabled={disabled} cancel={() => setConfirming(false)} approve={() => apply(ratings)} />}>
            <HighPriorityList items={high} />
        </OverlaySheet>;
    }

    return <OverlaySheet title="Review priorities" name="arc-triage" className="arc-home-sheet" onClose={cancel} foot={<>
        <button type="button" className="session-button" onClick={cancel}>Cancel</button>
        <button type="button" data-default-action className="session-button session-button-primary" disabled={disabled || ratings.length === 0}
            onClick={applySelected}>Apply selected</button>
    </>}>
        <div className="arc-home-dialog-body">
            <p className="arc-home-desc">Only checked tasks will change. P1 and P2 need separate approval.</p>
            {rows.length === 0 ? <p className="arc-home-muted">No unrated tasks.</p> : <ul className="arc-home-triage-list">
                {rows.map((row, index) => <TriageItem key={row.taskId} row={row} disabled={disabled} startsFocused={index === 0 && ratings.length === 0}
                    onCheck={(checked) => change(row.taskId, { checked })}
                    onPriority={(priority) => change(row.taskId, { priority, checked: true })} />)}
            </ul>}
            {total > rows.length ? <p className="arc-home-muted">{`Showing ${rows.length} of ${total} untriaged tasks.`}</p> : null}
        </div>
    </OverlaySheet>;
}

function TriageItem({ row, disabled, startsFocused, onCheck, onPriority }: {
    readonly row: TriageRow;
    readonly disabled: boolean;
    // Apply takes the focus when the dialog opens, unless nothing is chosen and it is disabled.
    readonly startsFocused: boolean;
    onCheck(checked: boolean): void;
    onPriority(priority: Priority): void;
}) {
    const { taskId, title, reason, pick } = row;
    return <li className="arc-home-triage-row">
        <div className="arc-home-triage-top">
            <label className="arc-home-check">
                <input type="checkbox" checked={pick.checked} disabled={disabled || pick.priority === null}
                    onChange={(event) => onCheck(event.target.checked)} />
                <span>{title}</span>
            </label>
            <select aria-label={`Priority for ${taskId}`} autoFocus={startsFocused} disabled={disabled} value={pick.priority ?? ""}
                onChange={(event) => onPriority(Number(event.target.value) as Priority)}>
                {pick.priority === null ? <option value="">Choose</option> : null}
                {PRIORITIES.map((priority) => <option key={priority} value={priority}>{`P${priority}`}</option>)}
            </select>
        </div>
        <p className="arc-home-muted">{reason === undefined ? taskId : `${taskId} · ${reason}`}</p>
    </li>;
}

function startingPicks(unrated: readonly UnratedTask[], proposals: readonly RateableProposal[]): Record<string, RowPick> {
    const byTask = new Map(proposals.map((proposal) => [proposal.taskId, proposal]));
    return Object.fromEntries(unrated.map((task) => {
        const proposal = byTask.get(task.taskId);
        const pick: RowPick = { checked: proposal !== undefined && proposal.priority >= CHECKED_FROM, priority: proposal?.priority ?? null };
        return [task.taskId, pick];
    }));
}

function triageRows(
    unrated: readonly UnratedTask[],
    proposals: readonly RateableProposal[],
    picks: Readonly<Record<string, RowPick>>,
): TriageRow[] {
    const byTask = new Map(proposals.map((proposal) => [proposal.taskId, proposal]));
    return unrated.map((task) => ({
        taskId: task.taskId,
        title: task.title,
        reason: byTask.get(task.taskId)?.reason,
        pick: picks[task.taskId] ?? { checked: false, priority: null },
    }));
}

// Only checked rows with a priority are applied. A row without one cannot be checked.
function chosenRatings(rows: readonly TriageRow[]): Rating[] {
    return rows.flatMap((row) => (row.pick.checked && row.pick.priority !== null
        ? [{ taskId: row.taskId, priority: row.pick.priority }]
        : []));
}
