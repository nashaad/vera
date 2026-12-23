import type { ReactNode } from "react";

import type { PriorityCounts } from "./section-props.ts";
import { LoadLine, StaleReadLine, SummaryFooter } from "./summary-parts.tsx";

export interface OpenTasksSummaryProps {
    // Null until the first read succeeds.
    readonly priorityCounts: PriorityCounts | null;
    readonly readFailed: boolean;
    // The result of the last triage opened from this card.
    readonly triageNotice: ReactNode;
    onOpenPriority(priority: number): void;
    onTriage(): void;
}

export function OpenTasksSummary({ priorityCounts, readFailed, triageNotice, onOpenPriority, onTriage }: OpenTasksSummaryProps) {
    return <>
        <section className="arc-home-health" aria-labelledby="arc-home-open-title">
            <div className="arc-home-health-head">
                <h2 id="arc-home-open-title" className="arc-home-health-title">Open tasks</h2>
            </div>
        </section>
        <div className="arc-home-card">
            {priorityCounts === null ? <LoadLine readFailed={readFailed} /> : <>
                {readFailed ? <StaleReadLine /> : null}
                <SummaryFooter counts={priorityCounts} onOpenPriority={onOpenPriority} onTriage={onTriage} />
            </>}
            {triageNotice}
        </div>
    </>;
}
