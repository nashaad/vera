import type { ReactNode } from "react";

import type { HealthAssessor, HealthReport, HealthStatus } from "../../../../../../packages/arc/src/health/report-types.ts";
import { CheckIcon, GearIcon, ListIcon, RefreshIcon } from "../../../components/Icons.tsx";
import { leftOutText } from "./assessment-summary.ts";
import { PriorityChip } from "./PriorityChip.tsx";
import type { PriorityCounts } from "./section-props.ts";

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

const STATUS_LABELS: Readonly<Record<HealthStatus, string>> = {
    needs_attention: "Needs attention",
    watch: "Watch",
    clear: "No active warnings",
};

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
            {props.report === null ? null : <CardTop report={props.report} stale={props.stale} />}
            {loaded ? <Assessment {...props} /> : <LoadLine readFailed={props.readFailed} />}
            {props.report === null ? null : <LeftOut report={props.report} />}
            {props.error !== null ? <p className="arc-home-error" role="alert">{props.error}</p> : null}
            {props.cancelled ? <p className="arc-home-muted" role="status">Assessment cancelled.</p> : null}
            {props.priorityCounts !== null ? <SummaryFooter {...props} counts={props.priorityCounts} /> : null}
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

function LoadLine({ readFailed }: { readonly readFailed: boolean }) {
    if (readFailed) return <p className="arc-home-error" role="alert">Home could not be read.</p>;
    return <p className="arc-home-muted" role="status">Loading Home...</p>;
}

function CardTop({ report, stale }: { readonly report: HealthReport; readonly stale: boolean }) {
    return <div className="arc-home-card-top">
        <StatusPill report={report} />
        {stale ? <span className="arc-home-muted">Reassess to update</span> : null}
    </div>;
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
        {readFailed ? <p className="arc-home-error" role="alert">Home could not be read. The last values are shown.</p> : null}
    </>;
}

function StatusPill({ report }: { readonly report: HealthReport }) {
    return <span className="arc-home-status" data-status={report.status}>
        <span className="arc-home-dot" aria-hidden="true" />
        {STATUS_LABELS[report.status]}
    </span>;
}

// P1 and P2 chips open their filtered lists. The right side holds the triage action, or "All triaged".
function SummaryFooter(props: HomeSummaryProps & { readonly counts: PriorityCounts }) {
    const untriaged = props.counts.get(0) ?? 0;
    return <div className="arc-home-footer">
        <ul className="arc-home-chips">
            {[1, 2].map((priority) => <li key={priority}>
                <PriorityChip priority={priority} count={props.counts.get(priority) ?? 0} onOpen={() => props.onOpenPriority(priority)} />
            </li>)}
        </ul>
        {untriaged === 0
            ? <span className="arc-home-ok"><CheckIcon />All triaged</span>
            : <button type="button" className="arc-home-link" onClick={props.onTriage}>
                <ListIcon />{`Triage ${untriaged} ${untriaged === 1 ? "task" : "tasks"}`}
            </button>}
    </div>;
}
