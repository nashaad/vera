import { useEffect, useMemo, useRef, useState } from "react";

import type { TaskListOrder, TaskStatus } from "../../../../../packages/arc/src/types.ts";
import { useContext } from "react";
import { TaskViewNavigationContext } from "./TaskViewNavigation.tsx";
import { ViewEnvContext } from "../../views/env.tsx";
import { agentLabel } from "./AgentPicker.tsx";
import { taskStatuses } from "./NewTaskForm.tsx";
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

function VisibleTasks({ source, display: settings, onDisplayChange, onOpenTask, onSaveFilter, initialFilter, visibility }: LiveTasksProps & { visibility: ArcPageVisibility }) {
    const navigation = useContext(TaskViewNavigationContext);
    const sessions = useContext(ViewEnvContext)?.connection.sessionRows ?? [];
    const workspace = !!navigation;
    const recent = !!navigation?.recent;
    const display: ArcDisplaySettings = recent ? { ...settings, layout: "list", order: "updated", groupBy: "none" } : settings;
    const [place, setPlace] = useState("");
    useEffect(() => {
        let current = true;
        void source.status().then((state) => { if (current && state.state === "ready") setPlace(state.place); }, () => {});
        return () => { current = false; };
    }, [source]);
    const filter = useRef<ArcTaskListOptions>(initialFilter ?? {});
    const order: TaskListOrder | "title" = display.order === "updated" ? "recently_updated"
        : display.order === "target" ? "priority" : display.order;
    const list = useMemo(() => new ArcPageController<ArcTaskRow, ArcTaskListOptions>({
        query: filter.current,
        limit: recent ? 10 : undefined,
        fetch: (request) => source.loadTasks({ ...request, query: { ...request.query, order } }),
        samePage: sameArcPage,
        sameError: sameArcError,
        visibility,
    }), [source, visibility, order, recent]);
    const board = useMemo(() => new ArcBoardController<string | number | null, ArcTaskRow, ArcTaskListOptions, ArcTaskListOptions>({
        filter: filter.current,
        count: async (request) => {
            const counts = await source.countTasks({ ...request, query: { options: { ...request.query, order }, groupBy: display.groupBy } });
            if (!counts.groups.length || !workspace || display.groupBy !== "status" || request.query.status || request.cursor || counts.nextCursor || request.limit < taskStatuses.length) return counts;
            return { groups: taskStatuses.map((status) => counts.groups.find((group) => group.key === status) ?? { key: status, count: 0 }), nextCursor: null };
        },
        list: (request) => source.loadTasks({ ...request, query: { ...request.query, order } }),
        groupQuery: (query, key) => {
            if (display.groupBy === "status") {
                if (typeof key !== "string") throw new Error("Invalid task status group.");
                return { ...query, status: key as TaskStatus };
            }
            if (display.groupBy === "project") return { ...query, project: key };
            if (display.groupBy === "epic") return { ...query, epic: key };
            if (display.groupBy === "assignee") return { ...query, assignee: key === null ? null : String(key) };
            if (display.groupBy === "priority") return { ...query, priority: Number(key) };
            return query;
        },
        samePage: sameArcPage,
        sameError: sameArcError,
        visibility,
    }), [source, visibility, order, display.groupBy, workspace]);
    useEffect(() => {
        const refresh = () => { if (display.layout === "board") board.refreshNow(); else list.refreshNow(); };
        document.addEventListener("arc-record-closed", refresh);
        return () => document.removeEventListener("arc-record-closed", refresh);
    }, [board, list, display.layout]);
    useEffect(() => () => board.dispose(), [board]);
    const [inspection, setInspection] = useState(false);
    const state = useArcList(list, display.layout === "list" || inspection);
    const totals = useMemo(() => new ArcPageController<number, null>({
        query: null, visibility, limit: 1, samePage: sameArcPage, sameError: sameArcError,
        fetch: async ({ signal }) => {
            const page = await source.countTasks({ query: { options: {}, groupBy: "none" }, cursor: null, limit: 1, signal });
            return { items: [page.groups[0]?.count ?? 0], nextCursor: null };
        },
    }), [source, visibility]);
    const paged = state.backCount > 0 || !!state.page?.nextCursor;
    const filtered = Object.values(state.query).some((value) => value !== undefined && value !== false && value !== "");
    const countNeeded = workspace && (paged || filtered || display.layout === "board");
    const total = useArcList(totals, countNeeded);
    useEffect(() => {
        if (!countNeeded) return;
        const refresh = () => totals.refreshNow();
        document.addEventListener("arc-record-closed", refresh);
        return () => document.removeEventListener("arc-record-closed", refresh);
    }, [countNeeded, totals]);
    return <ArcTasksPage
        total={countNeeded ? total.page?.items[0] : undefined}
        rows={listData(state)}
        showMetadataMessages={false}
        sessionUnavailable
        filterChoices={{ places: place ? [place] : [] }}
        display={display}
        onDisplayChange={onDisplayChange}
        onOpenTask={onOpenTask}
        listController={list}
        paged={!recent && paged}
        listPagination={!recent && listPagination(list, state, "Tasks", true)}
        board={{ controller: board, groupKey: arcGroupKey, groupLabel: (key) => display.groupBy === "priority" ? key ? "P" + key : "No priority"
            : display.groupBy === "assignee" ? key ? agentLabel(String(key), sessions) : "Unassigned" : display.groupBy === "epic" && key === null ? "No epic" : arcGroupLabel(key) }}
        moveTask={(id, status) => source.updateTask(id, { status }, {})}
        createSource={source.taskCreate}
        epicSource={source}
        onRefreshTasks={() => {
            list.refreshNow();
            board.refreshNow();
        }}
        onCheckTasks={(signal) => display.layout === "board"
            ? refreshArcForCreate(board, (current) => `Tasks found in loaded groups: ${current.columns.reduce((total, column) => total + column.count, 0)}. Check the list.`, signal)
            : refreshArcForCreate(list, (current) => `Tasks found on this page: ${current.page?.items.length ?? 0}. Check the list.`, signal)}
        onInspectionChange={setInspection}
        onFilterChange={(next) => { filter.current = next; }}
        onSaveFilter={onSaveFilter}
        initialFilter={initialFilter}
    />;
}
