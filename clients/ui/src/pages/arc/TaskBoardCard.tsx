import { AgentIcon, ChatIcon, FolderIcon, LayersIcon } from "../../components/Icons.tsx";
import { useOptionalDrag } from "../../workbench/drag.tsx";
import { AssignedAgent } from "./AgentPicker.tsx";
import { arcAge } from "./ArcList.tsx";
import { StatusMark } from "./DesktopTaskTable.tsx";
import type { ArcDisplaySettings, ArcTaskRow } from "./types.ts";

interface TaskBoardCardProps {
    row: ArcTaskRow;
    display: ArcDisplaySettings;
    now: number;
    alwaysShowPlace?: boolean;
    selected?: boolean;
    onOpen: () => void;
}

export function TaskBoardCard({ row, display, now, alwaysShowPlace, selected, onOpen }: TaskBoardCardProps) {
    const drag = useOptionalDrag();
    const show = (key: ArcDisplaySettings["properties"][number]) => display.properties.includes(key);
    const sessions = row.sessionCount ?? (row.sessions.state === "ready" ? row.sessions.value.length : 0);
    const empty = "–";
    return <button type="button" className="arc-task-row" data-arc-task={row.id} data-status={row.status}
        draggable onDragStart={(event) => {
            drag?.start({ kind: "item", type: "arc.task", id: row.id }, event);
            if (display.groupBy === "status") event.dataTransfer.setData("application/x-vera-task", row.id);
        }}
        onClick={onOpen} title={row.title} aria-pressed={!!selected}>
        <span className="arc-card-header"><StatusMark status={row.status} />{show("id") && <code>{row.shortId}</code>}</span>
        <span className="arc-task-title">{row.title}</span>
        <span className="arc-task-card-meta">
            {show("priority") && (row.priority ? <span className="arc-table-priority" data-priority={row.priority}>P{row.priority}</span> : <span>{empty}</span>)}
            {show("project") && <span>{row.project && <FolderIcon />}<span>{row.project || empty}</span></span>}
            {show("epic") && <span>{row.epic && <LayersIcon />}<span>{row.epic || empty}</span></span>}
            {show("topic") && <span>{row.topic || empty}</span>}
            {show("assignee") && (row.assignee ? <AssignedAgent id={row.assignee} compact />
                : <span className="arc-card-avatar" title="Unassigned" aria-label="Unassigned"><AgentIcon /></span>)}
            {show("sessions") && <span>{sessions ? <><ChatIcon />{sessions}</> : empty}</span>}
            {(alwaysShowPlace || show("place")) && <span>{row.place}</span>}
            {show("age") && <span title={new Date(row.createdAt).toLocaleString()}>{arcAge(row.createdAt, now)}</span>}
        </span>
    </button>;
}
