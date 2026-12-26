import { useRef, type ReactNode } from "react";

import type { ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";
import type { HomeViewProps } from "./ArcHomePage.tsx";
import { HomeSections } from "./HomeSections.tsx";
import { OpenTasksSummary } from "./OpenTasksSummary.tsx";
import { PrioritiesSection } from "./PrioritiesSection.tsx";
import { RecordedDependenciesSection } from "./RecordedDependenciesSection.tsx";
import { sectionHeads } from "./section-counts.ts";
import { SectionOrderFooter } from "./SectionOrderFooter.tsx";
import { useHomeData } from "./use-home-data.ts";
import { useHomeWrites } from "./use-home-writes.ts";
import { useSectionLayout } from "./use-section-layout.ts";
import { useTriage } from "./use-triage.tsx";

const SECTIONS: readonly ArcHomeSection[] = ["dependencies", "priorities"];

// Home without an assessment: the open tasks by priority, and the dependencies recorded between them.
export function RecordedHome({ homeSettings, onOpenTask, onOpenTasks, visibility }: HomeViewProps) {
    const bridge = window.veraDesktop;
    const { snapshot, error, refresh } = useHomeData(bridge, visibility, { readDependencies: true });
    const writes = useHomeWrites(bridge, refresh);
    const root = useRef<HTMLDivElement>(null);
    const visible = snapshot === null ? [] : SECTIONS;
    const layout = useSectionLayout(homeSettings, visible, root);
    const priorityCounts = snapshot?.priorityCounts ?? null;
    const dependencies = snapshot?.dependencies ?? null;
    const triage = useTriage({ unrated: snapshot?.saved.unrated ?? [], priorityCounts, proposals: [], writes });
    const heads = sectionHeads({ dependencies, things: null, priorityCounts });
    const openPriority = (priority: number) => onOpenTasks?.(undefined, { priority, openOnly: true });

    const renderSection = (section: ArcHomeSection): ReactNode => {
        if (section === "dependencies") {
            return dependencies === null ? null : <RecordedDependenciesSection dependencies={dependencies} openTask={onOpenTask} />;
        }
        return <PrioritiesSection counts={priorityCounts ?? new Map()} highPriority={snapshot?.highPriority ?? null}
            openPriority={openPriority} onTriage={() => triage.open("priorities")} triageNotice={triage.noticeFor("priorities")} />;
    };

    return <div className="arc-page-scroll">
        <main className="arc-home-page" data-popover-bound ref={root}>
            <OpenTasksSummary priorityCounts={priorityCounts} readFailed={error !== null} onOpenPriority={openPriority}
                onTriage={() => triage.open("summary")} triageNotice={triage.noticeFor("summary")} />
            <HomeSections order={homeSettings.settings.order} open={homeSettings.settings.open} visible={visible}
                titles={heads.titles} tails={heads.tails} renderSection={renderSection} onToggle={layout.toggle} onMove={layout.place} />
            <SectionOrderFooter layout={layout} />
        </main>
        {triage.dialog}
    </div>;
}
