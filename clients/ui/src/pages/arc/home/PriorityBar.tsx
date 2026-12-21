import type { ReactNode } from "react";

export interface PriorityBarProps {
    // Open task counts by priority. Priority 0 is not rated.
    readonly counts: ReadonlyMap<number, number>;
    readonly onOpen: (priority: number) => void;
    // Sits at the right of the legend row.
    readonly action: ReactNode;
}

const ORDER: readonly number[] = [1, 2, 3, 4, 5, 0];

// One bar, one part per priority with open tasks. Each part and each legend count opens that priority's list.
export function PriorityBar({ counts, onOpen, action }: PriorityBarProps) {
    const parts = ORDER.map((priority) => ({ priority, count: counts.get(priority) ?? 0 }));
    const total = parts.reduce((sum, part) => sum + part.count, 0);
    if (total === 0) return <p className="arc-home-muted">No open tasks.</p>;
    return <div className="arc-home-priority-bar">
        <div className="arc-home-priority-track" role="group" aria-label="Open tasks by priority">
            {parts.filter((part) => part.count > 0).map((part) => <PriorityPart key={part.priority} {...part} onOpen={onOpen} />)}
        </div>
        <div className="arc-home-priority-legend-row">
            <ul className="arc-home-priority-legend">
                {parts.map((part) => <li key={part.priority}><LegendItem {...part} onOpen={onOpen} /></li>)}
            </ul>
            {action}
        </div>
    </div>;
}

interface PartProps {
    readonly priority: number;
    readonly count: number;
    onOpen(priority: number): void;
}

function PriorityPart({ priority, count, onOpen }: PartProps) {
    const label = openLabel(priority, count);
    return <button type="button" className="arc-home-priority-part" data-priority={priority} style={{ flexGrow: count }}
        title={label} aria-label={label} onClick={() => onOpen(priority)}>
        <span className="arc-home-priority-fill" aria-hidden="true" />
    </button>;
}

function LegendItem({ priority, count, onOpen }: PartProps) {
    const content = <>
        <span className="arc-home-priority-swatch" data-priority={priority} aria-hidden="true" />
        <span className="arc-home-priority-name">{legendName(priority)}</span>
        <b>{count}</b>
    </>;
    if (count === 0) return <span className="arc-home-priority-item">{content}</span>;
    return <button type="button" className="arc-home-priority-item" aria-label={openLabel(priority, count)} onClick={() => onOpen(priority)}>
        {content}
    </button>;
}

function legendName(priority: number): string {
    return priority === 0 ? "Not rated" : `P${priority}`;
}

function openLabel(priority: number, count: number): string {
    const tasks = count === 1 ? "task" : "tasks";
    if (priority === 0) return `${count} open ${tasks} not rated`;
    return `${count} open P${priority} ${tasks}`;
}
