import { useContext, useEffect, useRef, useState } from "react";

import { sessionPageOptions, sessionRows, type SessionRow } from "../../protocol/sessions.ts";
import { isFullSessionId, shortSessionId } from "../../../../../src/session-id.ts";
import { ViewEnvContext } from "../../views/env.tsx";
import { ArcPicker } from "./ArcPicker.tsx";

const emptyRows: readonly SessionRow[] = [];

export function agentLabel(id: string, rows: readonly SessionRow[]): string {
    const session = rows.find((row) => row.id === id);
    if (!session && !isFullSessionId(id)) return id;
    const short = shortSessionId(id);
    let length = short.length;
    while (length < id.length && rows.some((row) => row.id !== id && row.id.startsWith(id.slice(0, length)))) length++;
    const prefix = id.slice(0, length);
    return session && session.name !== short && session.name !== id ? `${session.name} · ${prefix}` : prefix;
}

export function AssignedAgent({ id, compact }: { id: string; compact?: boolean }) {
    const rows = useContext(ViewEnvContext)?.connection.sessionRows ?? emptyRows;
    const label = agentLabel(id, rows);
    if (compact) return <span className="arc-card-avatar" aria-label={label} title={label + " (" + id + ")"}>{label.slice(0, 1).toUpperCase()}</span>;
    return <span className="badge" title={id}>{label}</span>;
}

interface AgentPickerProps {
    label?: "Agent" | "Session";
    value?: string | null;
    filter?: boolean;
    showAvatar?: boolean;
    disabled?: boolean;
    onChange: (value: string | null | undefined) => void;
}

export function AgentPicker({ value, filter, showAvatar, disabled, onChange, label = "Agent" }: AgentPickerProps) {
    const env = useContext(ViewEnvContext);
    const first = env?.connection.sessionRows ?? emptyRows;
    const [open, setOpen] = useState(false);
    const [selected, setSelected] = useState<SessionRow>();
    const [cursor, setCursor] = useState<string>();
    const [page, setPage] = useState<{ rows: readonly SessionRow[]; next?: string }>();
    const [error, setError] = useState("");
    const [attempt, setAttempt] = useState(0);
    const list = useRef(env?.listAgents);
    list.current = env?.listAgents;
    const home = env?.connection.ready?.home;
    useEffect(() => {
        let current = true;
        setPage(undefined);
        setError("");
        if (open && list.current) {
            void list.current(sessionPageOptions(cursor)).then((result) => {
                if (current) setPage({ rows: sessionRows(result), next: result.next_cursor });
            }, (cause: unknown) => {
                if (current) setError(cause instanceof Error ? cause.message : "Could not load sessions.");
            });
        }
        return () => { current = false; };
    }, [open, cursor, attempt, home]);
    const rows = page?.rows ?? emptyRows;
    const next = page?.next;
    const choices = [
        ...(filter ? [{ value: "", label: label === "Agent" ? "All agents" : "All sessions" }] : []),
        ...(label === "Agent" ? [{ value: "none", label: "Unassigned" }] : []),
        ...rows.map(({ id }) => ({ value: `id:${id}`, label: agentLabel(id, rows), title: id })),
    ];
    const known = first.some((row) => row.id === value) ? first : selected?.id === value && selected ? [selected] : emptyRows;
    const display = value ? agentLabel(value, rows.some((row) => row.id === value) ? rows : known)
        : filter && value === undefined ? "Any" : "Unassigned";
    return <ArcPicker label={label} icon={showAvatar && value ? <span className="arc-card-avatar" aria-hidden="true">{display.slice(0, 1).toUpperCase()}</span> : undefined} display={display} title={value ?? undefined}
        value={value ? `id:${value}` : value === null || !filter ? "none" : ""}
        choices={choices} disabled={disabled} selected={value !== undefined && (filter || value !== null)}
        onChange={(choice) => {
            const id = choice === "" ? undefined : choice === "none" ? null : choice.slice(3);
            setSelected(rows.find((row) => row.id === id));
            onChange(id);
        }}
        onOpenChange={(nextOpen) => {
            setOpen(nextOpen);
            if (!nextOpen) setCursor(undefined);
        }}
        placementKey={rows.length}
        footer={<>
            {open && list.current && !page && !error ? <span role="status">Loading sessions...</span> : null}
            {error ? <div role="alert">{error} <button type="button" role="menuitem" className="ghost-btn" onClick={() => setAttempt(attempt + 1)}>Retry</button></div> : null}
            {cursor ? <button type="button" role="menuitem" className="ghost-btn" onClick={(event) => {
                event.currentTarget.closest<HTMLElement>('[role="menu"]')?.focus();
                setCursor(undefined);
            }}>First page</button> : null}
            {next ? <button type="button" role="menuitem" className="ghost-btn" onClick={(event) => {
                event.currentTarget.closest<HTMLElement>('[role="menu"]')?.focus();
                setCursor(next);
            }}>Next page</button> : null}
        </>}
    />;
}
