import { InspectorSplit } from "./InspectorSplit.tsx";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { AgentIcon, ChatIcon, ChevronRightIcon, FolderIcon, LayersIcon, PlusIcon } from "../../components/Icons.tsx";
import { ExpandIcon, XIcon } from "../../components/Icons.tsx";
import type { TaskInput, TaskStatus } from "../../../../../packages/arc/src/types.ts";
import { formatTaskDay, taskStatuses } from "./NewTaskForm.tsx";
import { ViewEnvContext } from "../../views/env.tsx";
import { useOptionalDrag } from "../../workbench/drag.tsx";
import { ArcChoice } from "./ArcChoice.tsx";
import { agentLabel, AgentPicker, AssignedAgent } from "./AgentPicker.tsx";
import { arcAge } from "./ArcList.tsx";
import { ScopedTaskLink } from "./ScopedTaskLink.tsx";
import { useArcSources } from "./sources.tsx";
import type { ArcDisplaySettings, ArcProperty, ArcSession, ArcTaskRow } from "./types.ts";

interface TableProps {
    rows: readonly ArcTaskRow[];
    display: ArcDisplaySettings;
    now: number;
    selected: string;
    inspecting: boolean;
    closeInspector: () => void;
    refresh?: () => void;
    showSessions: boolean;
    alwaysShowPlace?: boolean;
    openTask: (id: string) => void;
    createInGroup?: (row: ArcTaskRow) => void;
}

function label(status: string) {
    return status.charAt(0).toUpperCase() + status.slice(1).replaceAll("_", " ");
}

export function Inspector({ row, openTask, closeInspector, refresh }: Pick<TableProps, "openTask" | "closeInspector" | "refresh"> & { row: ArcTaskRow }) {
    const { arc } = useArcSources();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const sessionRows = useContext(ViewEnvContext)?.connection.sessionRows;
    const [sessions, setSessions] = useState<readonly ArcSession[]>();
    const [sessionError, setSessionError] = useState(false);
    async function update(patch: Partial<TaskInput>) {
        if (!arc || busy) return;
        setBusy(true);
        setError("");
        try { await arc.updateTask(row.id, patch, {}); refresh?.(); }
        catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update task."); }
        finally { setBusy(false); }
    }
    const [body, setBody] = useState<string>();
    useEffect(() => {
        let current = true;
        setSessionError(false);
        setSessions(undefined);
        setBody(undefined);
        void arc?.listTaskSessions(row.id, { limit: 25 }).then((page) => {
            if (current) setSessions(page.items);
        }, () => { if (current) setSessionError(true); });
        void arc?.getTask(row.id).then((task) => {
            if (current) setBody(task?.body || "No description");
        }, () => { if (current) setBody("Description unavailable."); });
        return () => { current = false; };
    }, [arc, row.id, row.updatedAt]);
    return <aside className="arc-inspector" aria-label="Task details" data-status={row.status}>
        <div className="arc-inspector-heading"><code>{row.shortId}</code><button type="button" className="ghost-btn" aria-label="Close task details" onClick={closeInspector}><XIcon /></button></div>
        <h2>{row.title}</h2>
        <button type="button" className="ghost-btn arc-inspector-open" onClick={() => openTask(row.id)}><ExpandIcon />Open task</button>
        <section><h3>Description</h3><p>{body?.split(/\r?\n/, 1)[0] ?? "Loading description..."}</p></section>
        {error && <p role="alert">{error}</p>}
        <section><h3>Properties</h3>
        <dl>{[["Status", <><StatusMark status={row.status} /><ArcChoice label="Task status" value={row.status} display={label(row.status)} disabled={busy}
            choices={taskStatuses.map((status) => ({ value: status, label: label(status) }))} onChange={(status) => void update({ status: status as TaskStatus })} /></>],
            ["Priority", <ArcChoice label="Task priority" value={String(row.priority ?? 0)} display={row.priority ? "P" + row.priority : "None"}
                choices={[0, 1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: n ? "P" + n : "None" }))}
                disabled={busy} onChange={(n) => void update({ priority: Number(n) })} />],
            ["Agent", <AgentPicker value={row.assignee} disabled={busy} onChange={(id) => void update({ assignee: id ?? null })} />],
            ["Project", row.project && row.projectKey != null ? <ScopedTaskLink scope={{ project: row.projectKey, projectName: row.project }}><FolderIcon />{row.project}<ChevronRightIcon /></ScopedTaskLink> : row.project],
            ["Epic", row.epic && row.epicKey != null && row.project && row.projectKey != null ? <ScopedTaskLink scope={{ project: row.projectKey, projectName: row.project, epic: row.epicKey, epicName: row.epic }}><LayersIcon />{row.epic}<ChevronRightIcon /></ScopedTaskLink> : row.epic],
            ["Topic", row.topic], ["Due date", row.dueAt === undefined ? undefined : formatTaskDay(row.dueAt)], ["Stored on", row.place]].map(([name, value]) =>
            <div key={String(name)}><dt>{name}</dt><dd>{value || "–"}</dd></div>)}</dl></section>
        <section><h3>Sessions</h3>{sessions?.length ? sessions.map((session) => {
            const known = sessionRows?.find((entry) => entry.id === session.id);
            const state = known?.status;
            const status = state === "working" ? "Running" : state === "completed" ? "Finished"
                : state === "waiting" ? "Waiting" : state === "idle" ? "Idle" : "Linked";
            return <div key={session.id} className="arc-inspector-session"><ChatIcon /><span title={session.id}>{session.title || session.id}</span>
                <small data-running={state === "working" || undefined}>{status}</small></div>;
        }) : <p>{sessionError ? "Linked sessions unavailable." : sessions ? "No linked sessions" : "Loading sessions..."}</p>}</section>
    </aside>;
}

export function DesktopTaskTable({ rows, display, now, selected, inspecting, closeInspector, refresh, showSessions, alwaysShowPlace, openTask, createInGroup }: TableProps) {
    const drag = useOptionalDrag();
    const sessions = useContext(ViewEnvContext)?.connection.sessionRows ?? [];
    const [collapsed, setCollapsed] = useState<readonly string[]>([]);
    const active = rows.find((row) => row.id === selected) ?? rows[0];
    const groups = new Map<string, { name: string; items: ArcTaskRow[] }>();
    for (const row of rows) {
        const name = display.groupBy === "none" ? "Tasks" : display.groupBy === "priority" ? row.priority ? "P" + row.priority : "No priority"
            : display.groupBy === "assignee" ? (row.assignee ? agentLabel(row.assignee, sessions) : "Unassigned") : row[display.groupBy] || "No " + display.groupBy;
        const identity = display.groupBy === "assignee" ? row.assignee : display.groupBy === "epic" ? row.epicKey : display.groupBy === "project" ? row.projectKey : undefined;
        const groupKey = identity === undefined ? "name:" + name : "id:" + identity;
        const group = groups.get(groupKey);
        if (group) group.items.push(row);
        else groups.set(groupKey, { name, items: [row] });
    }
    const orderedGroups = [...groups].sort(([, left], [, right]) => {
        if (display.groupBy === "assignee" && (!left.items[0]?.assignee || !right.items[0]?.assignee)) return Number(!left.items[0]?.assignee) - Number(!right.items[0]?.assignee);
        if (display.groupBy === "status") return taskStatuses.indexOf(left.name as TaskStatus) - taskStatuses.indexOf(right.name as TaskStatus);
        if (display.groupBy === "priority") return (left.items[0]!.priority || 6) - (right.items[0]!.priority || 6);
        if (display.groupBy === "epic" || display.groupBy === "project") {
            const leftHasGroup = Boolean(left.items[0]![display.groupBy]);
            const rightHasGroup = Boolean(right.items[0]![display.groupBy]);
            if (leftHasGroup !== rightHasGroup) return Number(leftHasGroup) - Number(rightHasGroup);
        }
        return left.name.localeCompare(right.name);
    });
    interface Column { key: ArcProperty; label: string; render: (row: ArcTaskRow) => ReactNode }
    const fields: Column[] = [
        { key: "priority", label: "Priority", render: (row) => row.priority ? <span className="arc-table-priority" data-priority={row.priority}>P{row.priority}</span> : null },
        { key: "project", label: "Project", render: (row) => row.project && <span className="arc-table-project"><FolderIcon />{row.projectKey != null ? <ScopedTaskLink scope={{ project: row.projectKey, projectName: row.project }}>{row.project}</ScopedTaskLink> : row.project}</span> },
        { key: "epic", label: "Epic", render: (row) => row.epic && <span className="arc-table-project"><LayersIcon />{row.project && row.epicKey != null && row.projectKey != null ? <ScopedTaskLink scope={{ project: row.projectKey, projectName: row.project, epic: row.epicKey, epicName: row.epic }}>{row.epic}</ScopedTaskLink> : row.epic}</span> },
        { key: "topic", label: "Topic", render: (row) => row.topic },
        { key: "assignee", label: "Agent", render: (row) => row.assignee ? <AssignedAgent id={row.assignee} compact /> : <span className="arc-table-avatar" title="Unassigned" aria-label="Unassigned"><AgentIcon /></span> },
        { key: "sessions", label: "Sessions", render: (row) => {
            const count = row.sessionCount ?? (row.sessions.state === "ready" ? row.sessions.value.length : 0);
            return count ? <span className="arc-table-session-count"><ChatIcon />{count}</span> : null;
        } },
        { key: "place", label: "Stored on", render: (row) => row.place },
        { key: "age", label: "Age", render: (row) => arcAge(row.createdAt, now) },
    ];
    const showId = display.properties.includes("id");
    const columns = fields.filter(({ key }) => (display.properties.includes(key) || key === "place" && alwaysShowPlace) && (key !== "sessions" || showSessions));
    return <InspectorSplit inspector={inspecting && active && <Inspector key={active.id} row={active} openTask={openTask} closeInspector={closeInspector} refresh={refresh} />}>
        <div className="arc-table-scroll arc-task-list" data-show-place={alwaysShowPlace || undefined} data-arc-pagination-target tabIndex={-1}>
            <table className="arc-task-table">
                <thead><tr><th scope="col">Task</th>{columns.map((col) => <th scope="col" key={col.key} data-column={col.key}>{col.label}</th>)}</tr></thead>
                {orderedGroups.map(([key, { name: group, items }]) => {
                    const groupName = display.groupBy === "status" ? label(group) : group;
                    const groupId = display.groupBy + ":" + key;
                    const expanded = !collapsed.includes(groupId);
                    return <tbody key={groupId}>
                        {display.groupBy !== "none" && <tr className="arc-table-section"><th scope="rowgroup" colSpan={columns.length + 1}>
                            <div><button type="button" className="arc-section-toggle" aria-expanded={expanded}
                                onClick={() => setCollapsed((current) => expanded ? [...current, groupId] : current.filter((item) => item !== groupId))}>
                                <ChevronRightIcon />{display.groupBy === "status" && <StatusMark status={group} />}{groupName}<small>{items.length}</small>
                            </button>{createInGroup && <button type="button" className="arc-section-add" title={`New task in ${groupName}`} aria-label={`New task in ${groupName}`}
                                onClick={() => createInGroup(items[0]!)}><PlusIcon /></button>}</div>
                        </th></tr>}
                        {expanded && items.map((row) => {
                            const open = () => openTask(row.id);
                            return <tr key={row.id} className="arc-table-record" data-status={row.status} data-active={inspecting && row.id === active?.id}
                                onClick={(event) => { if (!(event.target as HTMLElement).closest("button")) open(); }}>
                                <td><button type="button" className="arc-table-task" data-arc-task={row.id} title={row.title} aria-pressed={inspecting && row.id === active?.id}
                                    draggable onDragStart={(event) => drag?.start({ kind: "item", type: "arc.task", id: row.id }, event)} onClick={open}>
                                    <StatusMark status={row.status} /><code aria-hidden={!showId || undefined}>{showId ? row.shortId : ""}</code><strong>{row.title}</strong>
                                </button></td>{columns.map((col) => <td key={col.key} data-column={col.key}>{col.render(row) || "–"}</td>)}
                            </tr>;
                        })}
                    </tbody>;
                })}
            </table>
        </div>
    </InspectorSplit>;
}

export function StatusMark({ status }: { status: string }) {
    return <span className="arc-status arc-table-status" data-status={status} title={label(status)} aria-label={label(status)}>
        {status === "done" ? "✓" : status === "failed" ? "×" : status === "blocked" ? "!" : ""}
    </span>;
}
