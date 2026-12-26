import type { ReactNode } from "react";

import type { HealthAssessor, HealthReport } from "../../../../../../packages/arc/src/health/report-types.ts";
import { GearIcon, RefreshIcon } from "../../../components/Icons.tsx";
import { leftOutText } from "./assessment-summary.ts";
import type { PriorityCounts } from "./section-props.ts";
import { LoadLine, StaleReadLine, SummaryFooter } from "./summary-parts.tsx";

export interface HomeSummaryProps {
    readonly report: HealthReport | null;
    readonly stale: boolean;
    readonly now: Date;
    // Null until the first read succeeds.
    readonly priorityCounts: PriorityCounts | null;
    readonly readFailed: boolean;
    readonly assessor: HealthAssessor | null;
    readonly running: boolean;
    readonly error: string | null;
    readonly cancelled: boolean;
    readonly noteCount: number;
    // The result of the last triage opened from this card.
    readonly triageNotice: ReactNode;
    onAssess(): void;
    onCancel(): void;
    onConfigure(): void;
    onOpenPriority(priority: number): void;
    onTriage(): void;
}

export function formatAge(assessedAt: string, now: Date): string {
    const minutes = Math.floor((now.getTime() - Date.parse(assessedAt)) / 60_000);
    if (minutes < 1) return "Assessed just now";
    if (minutes < 60) return `Assessed ${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `Assessed ${hours}h ago`;
    return `Assessed ${Math.floor(hours / 24)}d ago`;
}

export function HomeSummary(props: HomeSummaryProps) {
    const loaded = props.priorityCounts !== null;
    return <>
        <section className="arc-home-health" aria-labelledby="arc-home-health-title">
            <div className="arc-home-health-head">
                <h2 id="arc-home-health-title" className="arc-home-health-title">Health</h2>
                {props.report === null ? null : <span className="arc-home-age">
                    {props.stale ? "Assessment out of date" : formatAge(props.report.assessedAt, props.now)}
                </span>}
            </div>
            <Actions {...props} loaded={loaded} />
            <p className="arc-visually-hidden" role="status">{props.running ? "Assessment running." : ""}</p>
        </section>
        <div className="arc-home-card">
            {props.report !== null && props.stale ? <p className="arc-home-muted">Reassess to update</p> : null}
            {loaded ? <Assessment {...props} /> : <LoadLine readFailed={props.readFailed} />}
            {props.report === null ? null : <LeftOut report={props.report} />}
            {props.error !== null ? <p className="arc-home-error" role="alert">{props.error}</p> : null}
            {props.cancelled ? <p className="arc-home-muted" role="status">Assessment cancelled.</p> : null}
            {props.priorityCounts !== null ? <SummaryFooter counts={props.priorityCounts} onOpenPriority={props.onOpenPriority} onTriage={props.onTriage} /> : null}
            {props.triageNotice}
        </div>
    </>;
}

// Configure keeps its place and count while a run goes. Assess shows the run, and Cancel follows it.
function Actions(props: HomeSummaryProps & { readonly loaded: boolean }) {
    const configure = <button type="button" className="arc-home-outline-btn arc-home-configure" onClick={props.onConfigure}
        aria-label={configureLabel(props.noteCount)}>
        <GearIcon />
        <span>Configure</span>
        <span className="arc-home-count-square" aria-hidden="true">{props.noteCount}</span>
    </button>;
    const disabled = props.running || !props.loaded || props.assessor === null;
    const assessClass = props.running ? "arc-home-outline-btn arc-home-assessing" : "arc-home-outline-btn";
    return <div className="arc-home-actions">
        {configure}
        <button type="button" className={assessClass} disabled={disabled} onClick={props.onAssess}>
            <RefreshIcon />
            <span>{props.running ? "Assessing..." : "Assess"}</span>
        </button>
        {props.running ? <button type="button" className="arc-home-outline-btn" onClick={props.onCancel}>Cancel</button> : null}
    </div>;
}

function configureLabel(noteCount: number): string {
    if (noteCount === 0) return "Configure, no notes chosen";
    return `Configure, ${noteCount} ${noteCount === 1 ? "note" : "notes"} chosen`;
}

// Renders nothing when the assessment left nothing out.
function LeftOut({ report }: { readonly report: HealthReport }) {
    const text = leftOutText(report.sources);
    return text === "" ? null : <p className="arc-home-muted">{text}</p>;
}

function Assessment(props: HomeSummaryProps) {
    const { report, assessor, readFailed } = props;
    return <>
        {report ? <p className="arc-home-lead">{report.summary}</p> : <p className="arc-home-muted">No assessment yet.</p>}
        {assessor === null ? <p className="arc-home-muted">No default model is set. Choose one in Settings, then assess again.</p> : null}
        {readFailed ? <StaleReadLine /> : null}
    </>;
}
