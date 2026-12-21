import { useEffect, useRef, useState } from "react";

import type { HealthMark, HealthReport, LaterTask, UnratedTask } from "../../../../../../packages/arc/src/health/report-types.ts";
import { ARC_HOME_SECTIONS, DEFAULT_ARC_HOME_SETTINGS, type ArcHomeNote, type ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";
import type { ArcTaskListOptions } from "../TaskFilters.tsx";
import { useArcPageVisibility } from "../live-controls.tsx";
import type { ArcPageVisibility } from "../page-controller.ts";
import { ConfigureNotes } from "./ConfigureNotes.tsx";
import { HomeSections } from "./HomeSections.tsx";
import { HomeSummary } from "./HomeSummary.tsx";
import { LaterView } from "./LaterView.tsx";
import { rateableProposals } from "./home-lists.ts";
import { sectionHeads, snoozedWarnings } from "./section-counts.ts";
import { moveSection, isDefaultOrder, ARC_HOME_TITLES, type SectionPlacement } from "./section-order.ts";
import type { HighPriorityCounts, PriorityCounts } from "./section-props.ts";
import type { HomeSettingsState } from "./use-home-settings.ts";
import { TriageDialog } from "./TriageDialog.tsx";
import { cancelAssessment, runAssessment, useAssessment } from "./use-assessment.ts";
import { withNoteTitles } from "./note-titles.ts";
import { useHomeData, type HomeSnapshot } from "./use-home-data.ts";
import { useHomeWrites } from "./use-home-writes.ts";
import { WriteNotice } from "./WriteNotice.tsx";

export interface ArcHomePageProps {
    readonly view: "home" | "later";
    readonly homeSettings: HomeSettingsState;
    // Decides whether the task opens in the center pane or the right pane.
    readonly onOpenTask: (id: string) => void;
    readonly onOpenTasks?: (id?: number, criteria?: ArcTaskListOptions) => void;
    // Opens the existing New task form with this title.
    readonly onNewTask?: (title: string) => void;
}

type TriageOpener = "summary" | "priorities";

const CLOCK_MS = 30_000;

export function ArcHomePage(props: ArcHomePageProps) {
    const visibility = useArcPageVisibility();
    if (!visibility) return <div className="arc-empty" role="status">Home not loaded.</div>;
    return <HomeView {...props} visibility={visibility} />;
}

function useNow(): Date {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), CLOCK_MS);
        return () => clearInterval(timer);
    }, []);
    return now;
}

function HomeView({ view, homeSettings, onOpenTask, onOpenTasks, onNewTask, visibility }: ArcHomePageProps & { readonly visibility: ArcPageVisibility }) {
    const bridge = window.veraDesktop;
    const data = useHomeData(bridge, visibility);
    const assessment = useAssessment();
    const now = useNow();
    const root = useRef<HTMLDivElement>(null);
    const focusAfterMove = useRef<ArcHomeSection | null>(null);
    const [configuring, setConfiguring] = useState(false);
    const [triaging, setTriaging] = useState(false);
    const [triageOpener, setTriageOpener] = useState<TriageOpener>("summary");
    const returnFocus = useRef(false);
    const [announcement, setAnnouncement] = useState("");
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
    useEffect(() => {
        const section = focusAfterMove.current;
        if (section === null) return;
        focusAfterMove.current = null;
        root.current?.querySelector<HTMLElement>(`[data-grip="${section}"]`)?.focus();
    }, [settings.order]);

    const snapshot: HomeSnapshot | null = data.snapshot;
    const report: HealthReport | null = snapshot?.saved.report ?? null;
    const marks: readonly HealthMark[] = snapshot?.saved.marks ?? [];
    const priorityCounts: PriorityCounts | null = snapshot?.priorityCounts ?? null;
    const highPriority: HighPriorityCounts | null = snapshot?.highPriority ?? null;
    const taskTitles: ReadonlyMap<string, string> = new Map((snapshot?.saved.titles ?? []).map((task) => [task.taskId, task.title]));
    const available: ReadonlySet<string> = new Set(snapshot?.saved.available ?? []);
    const stale = report !== null && snapshot !== null && snapshot.eventSequence > report.sources.eventSequence;
    const visible = visibleSections(snapshot, report);
    const later: readonly LaterTask[] = snapshot?.saved.later ?? [];
    const unrated: readonly UnratedTask[] = snapshot?.saved.unrated ?? [];
    const heads = sectionHeads({ report, marks, later, available, now, priorityCounts });

    const place = (section: ArcHomeSection, target: ArcHomeSection, placement: SectionPlacement) => {
        const order = moveSection(settings.order, section, target, placement);
        focusAfterMove.current = section;
        homeSettings.update({ ...settings, order });
        const shown = order.filter((item) => visible.includes(item));
        setAnnouncement(`${ARC_HOME_TITLES[section]} moved to position ${shown.indexOf(section) + 1} of ${shown.length}.`);
    };
    const toggle = (section: ArcHomeSection) => {
        const open = settings.open.includes(section)
            ? settings.open.filter((item) => item !== section)
            : [...settings.open, section];
        homeSettings.update({ ...settings, open });
    };
    // The button leaves the page with its press, so focus goes to the first section.
    const resetOrder = () => {
        const { order } = DEFAULT_ARC_HOME_SETTINGS;
        focusAfterMove.current = order.find((section) => visible.includes(section)) ?? null;
        homeSettings.update({ ...settings, order });
        setAnnouncement("Section order reset.");
    };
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
    const openTriage = (opener: TriageOpener) => {
        setTriageOpener(opener);
        setTriaging(true);
    };
    const applyTriage = (ratings: Parameters<typeof writes.ratePriorities>[1]) => {
        setTriaging(false);
        void writes.ratePriorities("priorities", ratings);
    };
    // The result shows beside the button that opened the dialog.
    const triageNotice = <WriteNotice section="priorities" writes={writes} />;
    const shownError = assessment.error === null ? null : withNoteTitles(assessment.error, settings.notes);
    const openPriority = (priority: number) => onOpenTasks?.(undefined, { priority, openOnly: true });

    if (view === "later") {
        const snoozed = report === null ? [] : snoozedWarnings(report, marks, now);
        return <div className="arc-page-scroll">
            <main className="arc-home-page" data-popover-bound ref={root}>
                <LaterView later={later} snoozed={snoozed} writes={writes} openTask={onOpenTask} />
            </main>
        </div>;
    }

    return <div className="arc-page-scroll">
        <main className="arc-home-page" data-popover-bound ref={root}>
            <HomeSummary report={report} stale={stale} now={now} priorityCounts={priorityCounts}
                readFailed={data.error !== null} assessor={snapshot?.saved.assessor ?? null}
                running={assessment.running} error={shownError} cancelled={assessment.cancelled} noteCount={settings.notes.length}
                onAssess={assess} onCancel={() => cancelAssessment(bridge)} onConfigure={() => setConfiguring(true)}
                onOpenPriority={openPriority} onTriage={() => openTriage("summary")}
                triageNotice={triageOpener === "summary" ? triageNotice : null} />
            <HomeSections order={settings.order} open={settings.open} visible={visible} titles={heads.titles} tails={heads.tails}
                report={report} marks={marks} later={later} now={now} priorityCounts={priorityCounts ?? new Map()}
                highPriority={highPriority} taskTitles={taskTitles} available={available}
                writes={writes} openTask={onOpenTask} openPriority={openPriority} onTriage={() => openTriage("priorities")}
                triageNotice={triageOpener === "priorities" ? triageNotice : null}
                onNewTask={onNewTask} onToggle={toggle} onMove={place} />
            {isDefaultOrder(settings.order) ? null : <button type="button" className="arc-home-link arc-home-reset" onClick={resetOrder}>Reset order</button>}
            <p className="arc-visually-hidden" role="status" aria-live="polite">{announcement}</p>
        </main>
        {configuring ? <ConfigureNotes notes={settings.notes} report={report ?? undefined} running={assessment.running} bridge={bridge}
            save={saveNotes} close={closeConfigure} /> : null}
        {triaging ? <TriageDialog unrated={unrated} total={priorityCounts?.get(0) ?? 0}
            proposals={rateableProposals(report?.proposedPriorities ?? [], unrated, later)}
            disabled={writes.busy} cancel={() => setTriaging(false)} apply={applyTriage} /> : null}
    </div>;
}

// Nothing is listed before the first read. Without an assessment only priorities can be shown.
function visibleSections(snapshot: HomeSnapshot | null, report: HealthReport | null): readonly ArcHomeSection[] {
    if (snapshot === null) return [];
    return report ? ARC_HOME_SECTIONS : ["priorities"];
}
