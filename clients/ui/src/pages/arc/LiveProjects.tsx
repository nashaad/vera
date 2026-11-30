import { useEffect, useMemo, useRef } from "react";

import type { ProjectListOptions, ProjectStatus } from "../../../../../packages/arc/src/types.ts";
import { ArcProjectsPage } from "./ProjectsPage.tsx";
import type { ArcSource } from "./arc-source.ts";
import { ArcBoardController } from "./board-controller.ts";
import { refreshArcForCreate } from "./create-request.ts";
import { arcGroupKey, arcGroupLabel, listData, listPagination, sameArcError, sameArcPage, useArcList, useArcPageVisibility } from "./live-controls.tsx";
import { ArcPageController, type ArcPageVisibility } from "./page-controller.ts";
import { useArcSources } from "./sources.tsx";
import type { ArcDisplaySettings, ArcProjectCard } from "./types.ts";

interface LiveProjectsProps {
    source: ArcSource;
    display: ArcDisplaySettings;
    onDisplayChange: (display: ArcDisplaySettings) => void;
}

export function LiveProjects(props: LiveProjectsProps) {
    const visibility = useArcPageVisibility();
    if (!visibility) return <div className="arc-empty" role="status">Projects not loaded.</div>;
    return <VisibleProjects {...props} visibility={visibility} />;
}

function VisibleProjects({ source, display, onDisplayChange, visibility }: LiveProjectsProps & { visibility: ArcPageVisibility }) {
    const list = useMemo(() => new ArcPageController<ArcProjectCard, ProjectListOptions>({
        query: {},
        fetch: source.loadProjects,
        samePage: sameArcPage,
        sameError: sameArcError,
        visibility,
    }), [source, visibility]);
    const board = useMemo(() => new ArcBoardController<string | number | null, ArcProjectCard, ProjectListOptions, ProjectListOptions>({
        filter: {},
        count: source.countProjects,
        list: source.loadProjects,
        groupQuery: (query, key) => {
            if (typeof key !== "string") throw new Error("Invalid project status group.");
            return { ...query, status: key as ProjectStatus };
        },
        samePage: sameArcPage,
        sameError: sameArcError,
        visibility,
    }), [source, visibility]);
    useEffect(() => () => board.dispose(), [board]);
    const state = useArcList(list, display.layout === "list");
    const availability = useArcSources().availability?.state;
    const previousAvailability = useRef(availability);
    useEffect(() => {
        if (previousAvailability.current !== undefined && previousAvailability.current !== "ready" && availability === "ready") {
            list.refreshNow();
            board.refreshNow();
        }
        previousAvailability.current = availability;
    }, [availability, list, board]);
    return <ArcProjectsPage
        rows={listData(state)}
        display={display}
        onDisplayChange={onDisplayChange}
        board={{ controller: board, groupKey: arcGroupKey, groupLabel: arcGroupLabel }}
        listPagination={listPagination(list, state, "Projects", true)}
        createSource={source.projectCreate}
        epicSource={source}
        archiveLookup={source}
        onRefreshProjects={() => {
            list.refreshNow();
            board.refreshNow();
        }}
        onCheckProjects={(signal) => display.layout === "board"
            ? refreshArcForCreate(board, (current) => `Projects found in loaded groups: ${current.columns.reduce((total, column) => total + column.count, 0)}. Check the list.`, signal)
            : refreshArcForCreate(list, (current) => `Projects found on this page: ${current.page?.items.length ?? 0}. Check the list.`, signal)}
    />;
}
