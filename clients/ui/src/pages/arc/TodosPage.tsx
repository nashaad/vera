import { useRef, useState, type ReactNode } from "react";

import { useArcDesktop } from "./ArcDesktop.tsx";
import { ArcDisplay } from "./ArcDisplay.tsx";
import { ArcNewButton, ScreenHeading } from "./ArcHeader.tsx";
import { focusAddField } from "./todos/focus-add-field.ts";
import { LiveTodosPage } from "./todos/LiveTodosPage.tsx";
import { ArcList, ArcPlaceFilter, arcAge, arcPlaces } from "./ArcList.tsx";
import { arcDataMessage } from "./data-state.ts";
import type { ArcData, ArcDisplaySettings, ArcTodoRow, ArcTodosPageSource } from "./types.ts";

export interface ArcTodosPageProps {
    readonly rows: ArcData<readonly ArcTodoRow[]>;
    readonly placePicker?: ReactNode;
    readonly alwaysShowPlace?: boolean;
    readonly source?: ArcTodosPageSource;
    readonly display: ArcDisplaySettings;
    readonly onDisplayChange: (value: ArcDisplaySettings) => void;
    readonly onAdd?: (title: string) => void;
    readonly onToggle?: (id: string, done: boolean) => void;
    readonly queryUnavailableReason?: string;
    readonly boardUnavailableReason?: string;
    readonly now?: number;
}

export function ArcTodosPage(props: ArcTodosPageProps) {
    if (props.source !== undefined) {
        return <LiveTodosPage source={props.source} display={props.display} onDisplayChange={props.onDisplayChange} now={props.now} />;
    }
    return <FixtureTodosPage {...props} />;
}

function FixtureTodosPage({ rows, display, onDisplayChange, onAdd, onToggle, queryUnavailableReason, boardUnavailableReason, placePicker, alwaysShowPlace, now = Date.now() }: ArcTodosPageProps) {
    const desktop = useArcDesktop();
    const [place, setPlace] = useState("");
    const [title, setTitle] = useState("");
    const addInput = useRef<HTMLInputElement | null>(null);
    const items = rows.state === "ready" ? rows.value : [];
    const unavailable = queryUnavailableReason ?? arcDataMessage(rows, "Todos") ?? "Filters, grouping and ordering are not available.";
    const groups = items.length ? [{ name: "Todos", items }] : [];
    const renderRow = (row: ArcTodoRow) => <div key={row.id} className="arc-todo-row" data-arc-todo={row.id}>
            <input type="checkbox" aria-label={`Complete ${row.title}`} checked={row.done} disabled={onToggle === undefined} title={onToggle === undefined ? "Updating todos is not available." : undefined} onChange={(event) => onToggle?.(row.id, event.target.checked)} /><span className="arc-task-title">{row.title}</span>
            {display.properties.includes("priority") && row.priority !== undefined && row.priority > 0 ? <span className="badge">P{row.priority}</span> : null}
            {alwaysShowPlace || display.properties.includes("place") ? <span className="arc-meta">{row.place}</span> : null}
            {display.properties.includes("age") ? <span className="arc-meta">{arcAge(row.createdAt, now)}</span> : null}
        </div>;
    return <div className="arc-page-scroll"><main className={desktop ? "arc-page arc-todos-workspace" : "arc-page"}>
        <ScreenHeading
            title="Todos"
            controls={desktop ? placePicker ?? <ArcPlaceFilter places={arcPlaces(items)} value={place} disabledReason={unavailable} onChange={setPlace} /> : <ArcDisplay page="todos" value={display} onChange={onDisplayChange} queryUnavailableReason={unavailable} boardUnavailableReason={boardUnavailableReason} />}
            action={<ArcNewButton label="New todo" onClick={() => focusAddField(addInput.current)} />} />
        {!desktop && <div className="arc-toolbar">{placePicker ?? <ArcPlaceFilter places={arcPlaces(items)} value={place} disabledReason={unavailable} onChange={setPlace} />}</div>}
        <form className={desktop ? "search-field arc-quick-add" : "arc-quick-add"} onSubmit={(event) => { event.preventDefault(); if (title.trim() && onAdd !== undefined) { onAdd(title.trim()); setTitle(""); } }}>
            <span aria-hidden="true">+</span><input ref={addInput} aria-label="Add a todo" placeholder="Add a todo" value={title} disabled={onAdd === undefined} title={onAdd === undefined ? "Creating todos is not available." : undefined} onChange={(event) => setTitle(event.target.value)} /><span>Enter</span>
        </form>
        {rows.state === "ready" && unavailable !== undefined ? <p className="arc-meta">{unavailable}</p> : null}
        {rows.state !== "ready" ? <div className="arc-empty" role={rows.state === "failed" ? "alert" : "status"}>{arcDataMessage(rows, "Todos")}</div> : groups.length === 0 ? <div className="arc-empty">No todos to show.</div> : desktop ? <>
            <section aria-label="Open todos" className="arc-items">{items.filter((row) => !row.done).map(renderRow)}</section>
            <details className="arc-group"><summary>Done</summary>{items.filter((row) => row.done).map(renderRow)}</details>
        </> : <ArcList groups={groups} layout={display.layout} matchDisclosure={desktop} renderItem={renderRow} />}
    </main></div>;
}
