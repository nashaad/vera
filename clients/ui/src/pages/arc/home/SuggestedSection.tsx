import { useRef, useState } from "react";

import type { HealthSuggestion } from "../../../../../../packages/arc/src/health/report-types.ts";
import { RefreshIcon } from "../../../components/Icons.tsx";
import { openSuggestions } from "./home-lists.ts";
import { useRowFocus } from "./row-focus.ts";
import type { HomeSectionProps } from "./section-props.ts";
import { SnoozeDialog } from "./SnoozeDialog.tsx";
import { TaskIdLinks } from "./TaskIdLinks.tsx";
import { WriteNotice } from "./WriteNotice.tsx";

const LIST = "suggested";

// One suggestion at a time. "Suggest next" steps through the list in order, with no model call.
export function SuggestedSection({ report, later, available, openTask, writes, onNewTask }: HomeSectionProps) {
    const root = useRef<HTMLDivElement>(null);
    const [index, setIndex] = useState(0);
    const suggestions = openSuggestions(report.suggestions, later, available);
    const leaving = useRowFocus(root, LIST, suggestions.map(suggestionKey));
    const current = suggestions[index % suggestions.length];
    return (
        <div className="arc-home-content" ref={root}>
            {current === undefined
                ? <p className="arc-home-muted">{emptyText(report.suggestions.length > 0)}</p>
                : <SuggestionPanel suggestion={current} openTask={openTask} disabled={writes.busy}
                    onNext={suggestions.length > 1 ? () => setIndex((index + 1) % suggestions.length) : null}
                    onQueue={(taskId) => leaving(suggestionKey(current), writes.addToQueue("suggested", taskId))}
                    onNotNow={(taskId, until) => leaving(suggestionKey(current), writes.setMark("suggested", "task", taskId, until))}
                    onDraft={onNewTask === undefined ? null : () => onNewTask(current.title)} />}
            <WriteNotice section="suggested" writes={writes} />
        </div>
    );
}

function suggestionKey(suggestion: HealthSuggestion): string {
    return suggestion.taskId ?? `need:${suggestion.title}`;
}

function emptyText(hadSuggestions: boolean): string {
    return hadSuggestions ? "All available tasks are queued, in progress, waiting or set aside." : "Nothing suggested.";
}

interface SuggestionPanelProps {
    readonly suggestion: HealthSuggestion;
    readonly disabled: boolean;
    readonly onNext: (() => void) | null;
    readonly onDraft: (() => void) | null;
    openTask(id: string): void;
    onQueue(taskId: string): void;
    onNotNow(taskId: string, until: string | null): void;
}

function SuggestionPanel(props: SuggestionPanelProps) {
    const { suggestion, onNext } = props;
    return (
        <div className="arc-home-panel" data-suggestion data-row-list={LIST}>
            {suggestion.taskId === null
                ? <p className="arc-home-title">{suggestion.title}</p>
                : <SuggestedTask taskId={suggestion.taskId} title={suggestion.title} openTask={props.openTask} />}
            <p className="arc-home-desc">{suggestion.reason}</p>
            <div className="arc-home-panel-foot">
                {suggestion.taskId === null
                    ? <NeedActions disabled={props.disabled} onDraft={props.onDraft} />
                    : <TaskActions key={suggestion.taskId} taskId={suggestion.taskId} title={suggestion.title}
                        disabled={props.disabled} onQueue={props.onQueue} onNotNow={props.onNotNow} />}
                {onNext === null ? null : <button type="button" className="arc-home-link" onClick={onNext}>
                    <RefreshIcon />
                    Suggest next
                </button>}
            </div>
        </div>
    );
}

// After a suggestion leaves, focus goes to the next title and not to "Add to queue", so a second Enter queues nothing.
function SuggestedTask({ taskId, title, openTask }: { readonly taskId: string; readonly title: string; openTask(id: string): void }) {
    return (
        <div className="arc-home-panel-top">
            <button type="button" className="arc-home-title-link" data-row-action onClick={() => openTask(taskId)}>{title}</button>
            <TaskIdLinks ids={[taskId]} openTask={openTask} />
        </div>
    );
}

function NeedActions({ disabled, onDraft }: { readonly disabled: boolean; readonly onDraft: (() => void) | null }) {
    return (
        <div className="arc-home-panel-actions">
            {onDraft === null ? null : <button type="button" className="solid-btn" data-row-action disabled={disabled} onClick={onDraft}>Draft a task</button>}
        </div>
    );
}

function TaskActions({ taskId, title, disabled, onQueue, onNotNow }: Pick<SuggestionPanelProps, "disabled" | "onQueue" | "onNotNow"> & {
    readonly taskId: string;
    readonly title: string;
}) {
    const [snoozing, setSnoozing] = useState(false);
    return (
        <div className="arc-home-panel-actions">
            <button type="button" className="solid-btn" disabled={disabled} onClick={() => onQueue(taskId)}>Add to queue</button>
            <button type="button" className="arc-home-outline-btn" disabled={disabled} onClick={() => setSnoozing(true)}>Not now</button>
            {snoozing && <SnoozeDialog kind="task" title={title} disabled={disabled}
                cancel={() => setSnoozing(false)}
                pick={(until) => { setSnoozing(false); onNotNow(taskId, until); }} />}
        </div>
    );
}
