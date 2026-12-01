import type { ReactNode } from "react";

import { ChevronRightIcon } from "../../components/Icons.tsx";
import { ArcChoice } from "./ArcChoice.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import type { ArcItem, ArcLayout } from "./types.ts";

export interface ArcGroup<T extends ArcItem> {
    readonly name: string;
    readonly items: readonly T[];
}

export interface ArcListProps<T extends ArcItem> {
    readonly groups: readonly ArcGroup<T>[];
    readonly layout: ArcLayout;
    readonly collapsed?: readonly string[];
    readonly matchDisclosure?: boolean;
    readonly renderItem: (item: T) => ReactNode;
}

export function ArcList<T extends ArcItem>({ groups, layout, collapsed = [], matchDisclosure = false, renderItem }: ArcListProps<T>) {
    return <div className="arc-groups" data-layout={layout} data-arc-pagination-target tabIndex={-1}>
        {groups.map((group) => <details key={group.name} className="arc-group" open={!collapsed.includes(group.name)}>
            <summary className={matchDisclosure ? "arc-group-summary" : undefined}>
                {matchDisclosure ? <ChevronRightIcon className="arc-group-chevron" /> : null}{group.name}
            </summary>
            <div className="arc-items">{group.items.map((item) => <div key={item.id}>{renderItem(item)}</div>)}</div>
        </details>)}
    </div>;
}

export interface ArcPlaceFilterProps {
    readonly places: readonly string[];
    readonly value: string;
    readonly onChange: (value: string) => void;
    readonly disabledReason?: string;
}

export function ArcPlaceFilter({ places, value, onChange, disabledReason }: ArcPlaceFilterProps) {
    const desktop = useArcDesktop();
    const choices = [{ value: "", label: "All" }, ...places.map((place) => ({ value: place, label: place }))];
    const picker = <ArcChoice label="Stored on" value={value} display={value || "All"} choices={choices} onChange={onChange}
        disabled={disabledReason !== undefined} title={disabledReason} />;
    return desktop ? <div className="arc-select"><span>Stored on</span> {picker}</div> : <label className="arc-select">Stored on {picker}</label>;
}

export function arcPlaces(rows: readonly ArcItem[]): string[] {
    return [...new Set(rows.map((row) => row.place))].sort((a, b) => a.localeCompare(b));
}

export function arcDate(value: number | undefined): string {
    return value === undefined ? "" : new Date(value).toLocaleDateString();
}

export function arcAge(value: number, now: number): string {
    const hours = Math.max(0, Math.floor((now - value) / 3_600_000));
    if (hours < 1) return "now";
    if (hours < 24) return `${hours}h`;
    return `${Math.floor(hours / 24)}d`;
}
