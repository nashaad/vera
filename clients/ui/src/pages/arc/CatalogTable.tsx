import { ChevronRightIcon, FolderIcon, LayersIcon } from "../../components/Icons.tsx";
import { arcImageText } from "./arc-image-text.ts";
import { arcAge } from "./ArcList.tsx";
import { statusLabel } from "./catalog-page-data.ts";
import type { ArcProjectSummary, EpicProgress } from "../../../../../packages/arc/src/types.ts";

export interface CatalogRow {
    item: ArcProjectSummary & { projectName?: string; epicCount?: number };
    done: number;
    total: number;
    activity?: Pick<EpicProgress, "open" | "blocked">;
}

export const projectColumns = ["Status", "Epics", "Target", "Stored on", "Created"] as const;
export type CatalogColumn = typeof projectColumns[number] | "Open" | "Blocked" | "Project" | "Progress";

const targetDateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function catalogDate(value: string) {
    return targetDateFormat.format(new Date(value + "T12:00:00"));
}

export function CatalogCompletion({ done, total }: { done: number; total: number }) {
    return <span className="arc-completion"><progress value={done} max={total || 1} aria-label="Completion" /> {done}/{total}</span>;
}

function field(row: CatalogRow, column: CatalogColumn) {
    switch (column) {
        case "Project": return row.item.projectName;
        case "Status": return <span data-status={row.item.archivedAt ? "archived" : row.item.status} className="arc-state-label">{statusLabel(row.item)}</span>;
        case "Progress": return <CatalogCompletion done={row.done} total={row.total} />;
        case "Epics": return row.item.epicCount ?? "·";
        case "Open": return row.activity?.open ?? "·";
        case "Blocked": return row.activity?.blocked ?? "·";
        case "Target": return row.item.targetDate ? catalogDate(row.item.targetDate) : "–";
        case "Stored on": return row.item.place;
        case "Created": return <time dateTime={row.item.createdAt} title={new Date(row.item.createdAt).toLocaleString()}>{arcAge(Date.parse(row.item.createdAt), Date.now())}</time>;
    }
}

export function CatalogTable({ rows, root, board, columns, open, directory = false }: {
    directory?: boolean; rows: readonly CatalogRow[]; root: boolean; board: boolean; columns: readonly CatalogColumn[]; open: (id: number) => void;
}) {
    const fields: readonly CatalogColumn[] = root || directory ? columns : ["Status", "Progress", "Open", "Blocked"];
    const identity = ({ item }: CatalogRow) => <><span className="arc-catalog-icon">{root ? <FolderIcon /> : <LayersIcon />}</span><span className="arc-catalog-identity">
        <strong title={item.name}>{item.name}</strong>{item.brief && <small>{arcImageText(item.brief).split("\n", 1)[0]}</small>}</span></>;
    if (board && root) return <div className="arc-project-board">{rows.map((row) => <button className="arc-project-tile" key={row.item.key} data-arc-project={row.item.key} onClick={() => open(row.item.key)}>
        <span className="arc-table-task">{identity(row)}</span><span className="arc-tile-properties">{fields.filter((key) => key !== "Created").map((key) => <span key={key}>{field(row, key)}{key === "Epics" ? " epics" : ""}</span>)}</span>
    </button>)}</div>;
    return <div className="arc-table-scroll"><table className="arc-task-table arc-catalog-table" data-scoped-epics={!root && !directory || undefined}><thead><tr><th>{root ? "Project" : "Epic"}</th>
        {fields.map((key) => <th key={key} data-field={key}>{key}</th>)}{!root && !directory && <th aria-label="Open epic" />}</tr></thead>
        <tbody>{rows.map((row) => <tr className="arc-table-record" key={row.item.key} data-arc-project={root ? row.item.key : undefined}
            data-arc-epic={root ? undefined : row.item.key} onClick={(event) => { if (!(event.target as HTMLElement).closest("button")) open(row.item.key); }}>
            <td><button aria-label={row.item.name} className="arc-table-task" onClick={() => open(row.item.key)}>{identity(row)}</button></td>
            {fields.map((key) => <td key={key} data-field={key}>{field(row, key)}</td>)}{!root && !directory && <td><ChevronRightIcon /></td>}</tr>)}</tbody>
    </table></div>;
}
