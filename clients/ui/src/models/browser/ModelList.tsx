import { useEffect, type KeyboardEvent } from "react";

import { StarFilledIcon, StarIcon } from "../../components/Icons.tsx";
import { formatContext } from "../catalog.ts";
import { useWindowedRows } from "../useWindowedRows.ts";
import type { ModelChoice, ModelEntry } from "../settings.ts";
import { entryKey, isCurrent } from "./rows.ts";

export interface ModelListProps {
    readonly rows: readonly ModelEntry[];
    readonly empty: string;
    readonly selectedKey: string | undefined;
    readonly choice: ModelChoice | undefined;
    readonly pinned: ReadonlySet<string>;
    readonly enabled: boolean;
    readonly providerName: (provider: string) => string;
    readonly onSelect: (entry: ModelEntry) => void;
    readonly onOpen?: (entry: ModelEntry) => void;
    readonly onPick: (entry: ModelEntry) => void;
    readonly onPin: (entry: ModelEntry, on: boolean) => void;
}

export function ModelList({ rows, empty, selectedKey, choice, pinned, enabled, providerName, onSelect, onOpen, onPick, onPin }: ModelListProps) {
    const windowed = useWindowedRows(rows.length, 56);

    useEffect(() => {
        windowed.reveal(rows.findIndex((entry) => entryKey(entry) === selectedKey));
    }, [rows, selectedKey, windowed.reveal]);

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter") {
            const entry = rows.find((item) => entryKey(item) === selectedKey);
            if (entry?.available && enabled) { event.preventDefault(); onPick(entry); }
            return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        if (rows.length === 0) return;
        event.preventDefault();
        const index = rows.findIndex((entry) => entryKey(entry) === selectedKey);
        const step = event.key === "ArrowDown" ? 1 : -1;
        const next = index < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, index + step));
        onSelect(rows[next]!);
    };

    return (
        <>
            <div className="models-row models-row-head models-list-head">
                <span className="models-cell models-col-name">Model</span>
                <span className="models-cell models-col-context">Context</span>
                <span className="models-cell models-col-image">Images</span>
                <span className="models-cell models-col-pin" aria-hidden="true" />
            </div>
            <div className="models-list" ref={windowed.ref} onScroll={windowed.onScroll} tabIndex={0} onKeyDown={onKeyDown}>
                <div style={{ height: windowed.top }} />
                {rows.slice(windowed.start, windowed.end).map((entry) => {
                    const key = entryKey(entry);
                    const on = pinned.has(key);
                    const sub = `${entry.maker === undefined ? "" : `${entry.maker} · `}${providerName(entry.provider)}${entry.available ? "" : " · not offered now"}`;
                    return (
                        <div
                            key={key}
                            className="models-row"
                            data-on={key === selectedKey}
                            data-current={isCurrent(entry, choice)}
                            onClick={() => (onOpen ?? onSelect)(entry)}
                            onDoubleClick={() => { if (entry.available && enabled) onPick(entry); }}
                        >
                            <span className="models-cell models-col-name">
                                <span className="models-name-stack">
                                    <span className="models-name" title={entry.label}>{entry.shortLabel ?? entry.label}</span>
                                    <span className="models-sub" title={sub}>{sub}</span>
                                </span>
                                {entry.available && enabled ? <button type="button" className="button models-row-use" onDoubleClick={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onPick(entry); }}>Use in chat</button> : null}
                            </span>
                            <span className="models-cell models-col-context">{formatContext(entry.contextWindow) ?? "–"}</span>
                            <span className="models-cell models-col-image">{entry.imageSupport === undefined ? "–" : entry.imageSupport ? "Yes" : "No"}</span>
                            <span className="models-cell models-col-pin">
                                <button
                                    type="button"
                                    className="models-star"
                                    data-on={on}
                                    disabled={!enabled}
                                    aria-label={on ? "Remove from favorites" : "Add to favorites"}
                                    title={on ? "Remove from favorites" : "Add to favorites"}
                                    onDoubleClick={(event) => event.stopPropagation()}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        onPin(entry, !on);
                                    }}
                                >
                                    {on ? <StarFilledIcon className="models-star-icon" /> : <StarIcon className="models-star-icon" />}
                                </button>
                            </span>
                        </div>
                    );
                })}
                <div style={{ height: windowed.bottom }} />
                {rows.length === 0 && <div className="models-empty">{empty}</div>}
            </div>
        </>
    );
}
