import { useState, type ReactNode } from "react";

import { BranchIcon, ClockIcon, HalfCircleIcon, LayersIcon, LinkIcon, RefreshIcon, RepeatIcon } from "../../../components/Icons.tsx";
import { ChainStrip } from "./ChainStrip.tsx";
import { SnoozeDialog } from "./SnoozeDialog.tsx";
import { TaskIdLinks } from "./TaskIdLinks.tsx";
import type { TodoCard as TodoCardModel, TodoKind } from "./things-to-do.ts";

const LIST = "warnings";

export interface TodoCardProps {
    readonly card: TodoCardModel;
    readonly disabled: boolean;
    openTask(id: string): void;
    // Null when the card has no task to open and no way to draft one.
    readonly onDraft: (() => void) | null;
    // Snoozes the card's warnings until the given time, or until someone restores them.
    onLater(until: string | null): void;
    onRestore(): void;
}

export function TodoCard(props: TodoCardProps) {
    const { card } = props;
    return (
        <div className="arc-home-todo-card" data-kind={card.kind} data-row-list={LIST}>
            <div className="arc-home-todo-top">
                <span className="arc-home-todo-badge" aria-hidden="true"><KindIcon kind={card.kind} /></span>
                <h3 className="arc-home-title">{card.title}</h3>
            </div>
            <div className="arc-home-todo-reasons">
                {card.reasons.map((reason, index) => <p key={index} className="arc-home-muted">{reason}</p>)}
            </div>
            {card.strip === null ? <TaskIds card={card} openTask={props.openTask} /> : <ChainStrip strip={card.strip} openTask={props.openTask} />}
            <CardActions {...props} />
        </div>
    );
}

// Ids are left out when the chain strip shows the same tasks.
function TaskIds({ card, openTask }: { readonly card: TodoCardModel; openTask(id: string): void }) {
    const more = moreText(card.moreTasks);
    return (
        <p className="arc-home-todo-ids">
            <TaskIdLinks ids={card.taskIds} openTask={openTask} />
            {more === null ? null : <span className="arc-home-muted">{more}</span>}
            {card.inferred ? <span className="arc-home-muted">Inferred, not recorded in Arc</span> : null}
        </p>
    );
}

function moreText(count: number): string | null {
    return count > 0 ? `and ${count} more ${count === 1 ? "task" : "tasks"}` : null;
}

function CardActions(props: TodoCardProps) {
    const { card, disabled, openTask, onDraft, onLater, onRestore } = props;
    const lead = card.lead;
    return (
        <div className="arc-home-todo-actions">
            {lead !== null ? <button type="button" className="arc-home-outline-btn" onClick={() => openTask(lead)}>Open task</button> : null}
            {lead === null && onDraft !== null ? <button type="button" className="arc-home-outline-btn" disabled={disabled} onClick={onDraft}>Draft a task</button> : null}
            {card.kind === "holding" ? <button type="button" className="arc-home-outline-btn" data-row-action disabled={disabled}
                aria-label={`Restore: ${card.title}`} onClick={onRestore}>Restore</button> : null}
            {card.warningKeys.length > 0 ? <LaterButton title={card.title} disabled={disabled} onPick={onLater} /> : null}
        </div>
    );
}

function LaterButton({ title, disabled, onPick }: { readonly title: string; readonly disabled: boolean; onPick(until: string | null): void }) {
    const [snoozing, setSnoozing] = useState(false);
    return (
        <>
            <button type="button" className="arc-home-todo-quiet" data-row-action disabled={disabled}
                aria-label={`Later: ${title}`} onClick={() => setSnoozing(true)}>
                <ClockIcon />
                Later
            </button>
            {snoozing ? <SnoozeDialog title={title} disabled={disabled} cancel={() => setSnoozing(false)}
                pick={(until) => { setSnoozing(false); onPick(until); }} /> : null}
        </>
    );
}

// Every kind shares one badge colour. The icon says what sort of finding it is.
function KindIcon({ kind }: { readonly kind: TodoKind }): ReactNode {
    switch (kind) {
        case "chain":
        case "concentration":
        case "inversion":
        case "queueOrder":
            return <BranchIcon />;
        case "holding":
            return <ClockIcon />;
        case "cycle":
            return <RefreshIcon />;
        case "stuck":
            return <LinkIcon />;
        case "recurring_failure":
            return <RepeatIcon />;
        case "neglected_foundation":
            return <LayersIcon />;
        case "uneven_progress":
        case "objective_gap":
            return <HalfCircleIcon />;
    }
}
