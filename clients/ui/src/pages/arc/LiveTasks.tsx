import { useEffect, useMemo, useRef } from "react";

import type { TaskListOrder, TaskStatus } from "../../../../../packages/arc/src/types.ts";
import { ArcTasksPage } from "./TasksPage.tsx";
import type { ArcSaveTaskFilter, ArcTaskListOptions } from "./TaskFilters.tsx";
import type { ArcSource } from "./arc-source.ts";
import { ArcBoardController } from "./board-controller.ts";
import { refreshArcForCreate } from "./create-request.ts";
import { arcGroupKey, arcGroupLabel, listData, listPagination, sameArcError, sameArcPage, useArcList, useArcPageVisibility } from "./live-controls.tsx";
import { ArcPageController, type ArcPageVisibility } from "./page-controller.ts";
import type { ArcDisplaySettings, ArcTaskRow } from "./types.ts";

interface LiveTasksProps {
    source: ArcSource;
    display: ArcDisplaySettings;
    onDisplayChange: (display: ArcDisplaySettings) => void;
    onOpenTask: (id: string) => void;
    onSaveFilter?: ArcSaveTaskFilter;
    initialFilter?: ArcTaskListOptions;
}

export function LiveTasks(props: LiveTasksProps) {
    const visibility = useArcPageVisibility();
    if (!visibility) return <div className="arc-empty" role="status">Tasks not loaded.</div>;
    return <VisibleTasks {...props} visibility={visibility} />;
}

function VisibleTasks({ source, display, onDisplayChange, onOpenTask, onSaveFilter, initialFilter, visibility }: LiveTasksProps & { visibility: ArcPageVisibility }) {
    const filter = useRef<ArcTaskListOptions>(initialFilter ?? {});
    const order: TaskListOrder = display.order === "updated" ? "recently_updated"
        : display.order === "target" ? "priority" : display.order;
    const list = useMemo(() => new ArcPageController<ArcTaskRow, ArcTaskListOptions>({
        query: filter.current,
        fetch: (request) => source.loadTasks({ ...request, query: { ...request.query, order } }),
        samePage: sameArcPage,
        sameError: sameArcError,
        visibility,
    }), [source, visibility, order]);
    const board = useMemo(() => new ArcBoardController<string | number | null, ArcTaskRow, ArcTaskListOptions, ArcTaskListOptions>({
        filter: filter.current,
        count: (request) => source.countTasks({
            ...request,
            query: { options: { ...request.query, order }, groupBy: display.groupBy },
        }),
        list: (request) => source.loadTasks({ ...request, query: { ...request.query, order } }),
        groupQuery: (query, key) => {
            if (display.groupBy === "status") {
                if (typeof key !== "string") throw new Error("Invalid task status group.");
                return { ...query, status: key as TaskStatus };
            }
            if (display.groupBy === "project") return { ...query, project: key };
            if (display.groupBy === "epic") return { ...query, epic: key };
            return query;
        },
        samePage: sameArcPage,
        sameError: sameArcError,
        visibility,
    }), [source, visibility, order, display.groupBy]);
    useEffect(() => () => board.dispose(), [board]);
    const state = useArcList(list, display.layout === "list");
    return <ArcTasksPage
        rows={listData(state)}
        showMetadataMessages={false}
        sessionUnavailable
        staleUnavailable
        display={display}
        onDisplayChange={onDisplayChange}
        onOpenTask={onOpenTask}
        listController={list}
        listPagination={listPagination(list, state, "Tasks", true)}
        board={{ controller: board, groupKey: arcGroupKey, groupLabel: (key) => display.groupBy === "epic" && key === null ? "No epic" : arcGroupLabel(key) }}
        createSource={source.taskCreate}
        epicSource={source}
        onRefreshTasks={() => {
            list.refreshNow();
            board.refreshNow();
        }}
        onCheckTasks={(signal) => display.layout === "board"
            ? refreshArcForCreate(board, (current) => `Tasks found in loaded groups: ${current.columns.reduce((total, column) => total + column.count, 0)}. Check the list.`, signal)
            : refreshArcForCreate(list, (current) => `Tasks found on this page: ${current.page?.items.length ?? 0}. Check the list.`, signal)}
        onFilterChange={(next) => { filter.current = next; }}
        onSaveFilter={onSaveFilter}
        initialFilter={initialFilter}
    />;
}
