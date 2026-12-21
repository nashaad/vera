import { PriorityChip } from "./PriorityChip.tsx";
import type { PrioritySectionProps } from "./section-props.ts";

const PRIORITIES = [1, 2, 3, 4, 5] as const;

// Priority chips open the filtered list. Tasks without a priority open the triage dialog.
export function PrioritiesSection({ counts, highPriority, openPriority, onTriage, triageNotice }: PrioritySectionProps) {
    const untriaged = counts.get(0) ?? 0;
    return (
        <div className="arc-home-content">
            <ul className="arc-home-priorities">
                {PRIORITIES.map((priority) => (
                    <li key={priority}>
                        <PriorityChip priority={priority} count={counts.get(priority) ?? 0} onOpen={() => openPriority(priority)} />
                    </li>
                ))}
            </ul>
            {highPriority !== null && highPriority.open > 0 && (
                <p className="arc-home-desc arc-home-priority-note">
                    {`${highPriority.drafts} of ${highPriority.open} P1 and P2 tasks are drafts. ${highPriority.inProgress} in progress.`}
                </p>
            )}
            <div className="arc-home-panel-actions">
                {untriaged === 0
                    ? <span className="arc-home-muted">All triaged</span>
                    : <button type="button" className="arc-home-link" onClick={onTriage}>{`${untriaged} untriaged`}</button>}
            </div>
            {triageNotice}
        </div>
    );
}
