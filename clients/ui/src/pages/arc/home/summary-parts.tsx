import { CheckIcon, ListIcon } from "../../../components/Icons.tsx";
import { PriorityBar } from "./PriorityBar.tsx";
import type { PriorityCounts } from "./section-props.ts";

export function LoadLine({ readFailed }: { readonly readFailed: boolean }) {
    if (readFailed) return <p className="arc-home-error" role="alert">Home could not be read.</p>;
    return <p className="arc-home-muted" role="status">Loading Home...</p>;
}

export function StaleReadLine() {
    return <p className="arc-home-error" role="alert">Home could not be read. The last values are shown.</p>;
}

export interface SummaryFooterProps {
    readonly counts: PriorityCounts;
    onOpenPriority(priority: number): void;
    onTriage(): void;
}

// The priority bar opens each priority's list. The right side holds the triage action, or "All triaged".
export function SummaryFooter({ counts, onOpenPriority, onTriage }: SummaryFooterProps) {
    const untriaged = counts.get(0) ?? 0;
    const action = untriaged === 0
        ? <span className="arc-home-ok"><CheckIcon />All triaged</span>
        : <button type="button" className="arc-home-link" onClick={onTriage}>
            <ListIcon />{`Triage ${untriaged} ${untriaged === 1 ? "task" : "tasks"}`}
        </button>;
    return <div className="arc-home-footer">
        <PriorityBar counts={counts} onOpen={onOpenPriority} action={action} />
    </div>;
}
