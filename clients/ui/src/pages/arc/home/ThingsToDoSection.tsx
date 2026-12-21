import { useRef } from "react";

import { CheckCircleIcon } from "../../../components/Icons.tsx";
import { useRowFocus } from "./row-focus.ts";
import type { HomeSectionProps } from "./section-props.ts";
import { ShortList } from "./ShortList.tsx";
import { TodoCard } from "./TodoCard.tsx";
import type { DoneItem, ThingsToDo, TodoCard as TodoCardModel } from "./things-to-do.ts";
import { WriteNotice } from "./WriteNotice.tsx";

const LIST = "warnings";

export interface ThingsToDoSectionProps extends Pick<HomeSectionProps, "writes" | "openTask" | "onNewTask"> {
    readonly things: ThingsToDo;
}

// Three rows of two cards; a long list stays short until asked for.
const FIRST_CARDS = 6;

export function ThingsToDoSection({ things, writes, openTask, onNewTask }: ThingsToDoSectionProps) {
    const root = useRef<HTMLDivElement>(null);
    const leaving = useRowFocus(root, LIST, things.cards.map((card) => card.key));
    const empty = things.cards.length === 0 && things.done.length === 0;
    return (
        <div className="arc-home-content" ref={root}>
            {empty ? <p className="arc-home-muted">Nothing to do.</p> : null}
            {things.cards.length === 0 ? null : <ShortList items={things.cards} keyOf={(card) => card.key} listClassName="arc-home-todo-grid"
                first={FIRST_CARDS}
                renderItem={(card) => <TodoCard card={card} disabled={writes.busy} openTask={openTask}
                    onDraft={draftFor(card, onNewTask)}
                    onLater={(until) => leaving(card.key, writes.setMark("warnings", "warning", card.warningKeys, until))}
                    onRestore={() => leaving(card.key, restoreWrite(card, writes))} />} />}
            {things.done.length === 0 ? null : <DoneList items={things.done} openTask={openTask} />}
            <WriteNotice place="warnings" writes={writes} />
        </div>
    );
}

function draftFor(card: TodoCardModel, onNewTask: ((title: string) => void) | undefined): (() => void) | null {
    if (onNewTask === undefined || card.lead !== null) return null;
    return () => onNewTask(card.title);
}

// A holding card is a task that was set aside, so restoring it clears the task's mark.
function restoreWrite(card: TodoCardModel, writes: ThingsToDoSectionProps["writes"]): Promise<boolean> {
    return writes.clearMark("warnings", "task", card.lead === null ? [] : [card.lead]);
}

function DoneList({ items, openTask }: { readonly items: readonly DoneItem[]; openTask(id: string): void }) {
    return (
        <ul className="arc-home-done-list">
            {items.map((item) => (
                <li key={item.key} className="arc-home-done-row">
                    <CheckCircleIcon className="arc-home-done-icon" />
                    <code className="arc-home-done-id">{item.taskId}</code>
                    <button type="button" className="arc-home-done-title" onClick={() => openTask(item.taskId)}>{item.title}</button>
                </li>
            ))}
        </ul>
    );
}
