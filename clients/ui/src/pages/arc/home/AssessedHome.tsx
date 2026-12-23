import { useEffect, useRef, useState, type ReactNode } from "react";

import type { HealthMark, HealthReport, LaterTask, NamedTask, UnratedTask } from "../../../../../../packages/arc/src/health/report-types.ts";
import { ARC_HOME_SECTIONS, type ArcHomeNote, type ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";
import type { HomeViewProps } from "./ArcHomePage.tsx";
import { ConfigureNotes } from "./ConfigureNotes.tsx";
import { DependenciesSection } from "./DependenciesSection.tsx";
import { HiddenList } from "./HiddenList.tsx";
import { rateableProposals } from "./home-lists.ts";
import { HomeSections } from "./HomeSections.tsx";
import { HomeSummary } from "./HomeSummary.tsx";
import { withNoteTitles } from "./note-titles.ts";
import { PrioritiesSection } from "./PrioritiesSection.tsx";
import { sectionHeads } from "./section-counts.ts";
import type { HighPriorityCounts, PriorityCounts } from "./section-props.ts";
import { SectionOrderFooter } from "./SectionOrderFooter.tsx";
import { SuggestedSection } from "./SuggestedSection.tsx";
import { snoozedCards, thingsToDo, type SnoozedCard, type ThingsToDo } from "./things-to-do.ts";
import { ThingsToDoSection } from "./ThingsToDoSection.tsx";
import { cancelAssessment, runAssessment, useAssessment } from "./use-assessment.ts";
import { useHomeData, type HomeSnapshot } from "./use-home-data.ts";
import { useHomeWrites } from "./use-home-writes.ts";
import { useSectionLayout } from "./use-section-layout.ts";
import { useTriage } from "./use-triage.tsx";

const CLOCK_MS = 30_000;

function useNow(): Date {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), CLOCK_MS);
        return () => clearInterval(timer);
    }, []);
    return now;
}

// Home with the saved assessment, the controls that run a new one, and what it found.
export function AssessedHome({ homeSettings, onOpenTask, onOpenTasks, onNewTask, visibility }: HomeViewProps) {
    const bridge = window.veraDesktop;
    const data = useHomeData(bridge, visibility, { readDependencies: false });
    const assessment = useAssessment();
    const now = useNow();
    const root = useRef<HTMLDivElement>(null);
    const [configuring, setConfiguring] = useState(false);
    const returnFocus = useRef(false);
    const { refresh } = data;
    const writes = useHomeWrites(bridge, refresh);
    const wasRunning = useRef(assessment.running);
    useEffect(() => {
        if (wasRunning.current && !assessment.running) refresh();
        wasRunning.current = assessment.running;
    }, [assessment.running, refresh]);
    const settings = homeSettings.settings;
    useEffect(() => {
        if (configuring || !returnFocus.current) return;
        returnFocus.current = false;
        root.current?.querySelector<HTMLElement>(".arc-home-configure")?.focus();
    }, [configuring]);

    const snapshot: HomeSnapshot | null = data.snapshot;
    const report: HealthReport | null = snapshot?.saved.report ?? null;
    const marks: readonly HealthMark[] = snapshot?.saved.marks ?? [];
    const priorityCounts: PriorityCounts | null = snapshot?.priorityCounts ?? null;
    const highPriority: HighPriorityCounts | null = snapshot?.highPriority ?? null;
    const tasks: ReadonlyMap<string, NamedTask> = new Map((snapshot?.saved.tasks ?? []).map((task) => [task.taskId, task]));
    const available: ReadonlySet<string> = new Set(snapshot?.saved.available ?? []);
    const stale = report !== null && snapshot !== null && snapshot.eventSequence > report.sources.eventSequence;
    const visible = visibleSections(snapshot, report);
    const layout = useSectionLayout(homeSettings, visible, root);
    const later: readonly LaterTask[] = snapshot?.saved.later ?? [];
    const unrated: readonly UnratedTask[] = snapshot?.saved.unrated ?? [];
    const things: ThingsToDo | null = report === null ? null : thingsToDo({ report, marks, later, tasks, now });
    const snoozed: readonly SnoozedCard[] = report === null ? [] : snoozedCards({ report, marks, tasks, now });
    const heads = sectionHeads({ dependencies: report, things, priorityCounts });
    const proposals = rateableProposals(report?.proposedPriorities ?? [], unrated, later);
    const triage = useTriage({ unrated, priorityCounts, proposals, writes });

    const assess = () => {
        void runAssessment(bridge, settings.notes.map((note) => note.id));
    };
    const closeConfigure = () => {
        returnFocus.current = true;
        setConfiguring(false);
    };
    const saveNotes = (notes: readonly ArcHomeNote[]) => {
        homeSettings.update({ ...settings, notes });
        closeConfigure();
    };
    const shownError = assessment.error === null ? null : withNoteTitles(assessment.error, settings.notes);
    const openPriority = (priority: number) => onOpenTasks?.(undefined, { priority, openOnly: true });

    const renderSection = (section: ArcHomeSection): ReactNode => {
        if (section === "priorities") {
            return <PrioritiesSection counts={priorityCounts ?? new Map()} highPriority={highPriority} openPriority={openPriority}
                onTriage={() => triage.open("priorities")} triageNotice={triage.noticeFor("priorities")} />;
        }
        if (report === null || things === null) return null;
        if (section === "warnings") return <ThingsToDoSection things={things} writes={writes} openTask={onOpenTask} onNewTask={onNewTask} />;
        const shared = { report, marks, later, now, tasks, available, openTask: onOpenTask, writes, onNewTask };
        return section === "dependencies" ? <DependenciesSection {...shared} /> : <SuggestedSection {...shared} />;
    };

    return <div className="arc-page-scroll">
        <main className="arc-home-page" data-popover-bound ref={root}>
            <HomeSummary report={report} stale={stale} now={now} priorityCounts={priorityCounts}
                readFailed={data.error !== null} assessor={snapshot?.saved.assessor ?? null}
                running={assessment.running} error={shownError} cancelled={assessment.cancelled} noteCount={settings.notes.length}
                onAssess={assess} onCancel={() => cancelAssessment(bridge)} onConfigure={() => setConfiguring(true)}
                onOpenPriority={openPriority} onTriage={() => triage.open("summary")}
                triageNotice={triage.noticeFor("summary")} />
            <HomeSections order={settings.order} open={settings.open} visible={visible} titles={heads.titles} tails={heads.tails}
                renderSection={renderSection} onToggle={layout.toggle} onMove={layout.place} />
            <HiddenList later={later} snoozed={snoozed} writes={writes} openTask={onOpenTask} />
            <SectionOrderFooter layout={layout} />
        </main>
        {configuring ? <ConfigureNotes notes={settings.notes} report={report ?? undefined} running={assessment.running} bridge={bridge}
            save={saveNotes} close={closeConfigure} /> : null}
        {triage.dialog}
    </div>;
}

// Nothing is listed before the first read. Without an assessment only priorities can be shown.
function visibleSections(snapshot: HomeSnapshot | null, report: HealthReport | null): readonly ArcHomeSection[] {
    if (snapshot === null) return [];
    return report ? ARC_HOME_SECTIONS : ["priorities"];
}
