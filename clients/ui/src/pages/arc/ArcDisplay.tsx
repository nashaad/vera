import { CheckIcon, ColumnsIcon, ListIcon, SlidersIcon } from "../../components/Icons.tsx";
import { useEffect, useRef, useState } from "react";

import { usePopoverPlacement } from "../../components/usePopoverPlacement.ts";
import { ArcChoice } from "./ArcChoice.tsx";
import { useArcDesktop } from "./ArcDesktop.tsx";
import type { ArcPickerChoice } from "./ArcPicker.tsx";
import type { ArcDisplaySettings, ArcGroupBy, ArcOrder, ArcPageName, ArcProperty } from "./types.ts";

const PROPERTIES: Record<ArcPageName, readonly [ArcProperty, string][]> = {
    tasks: [
        ["id", "ID"], ["priority", "Priority"], ["project", "Project"], ["epic", "Epic"], ["topic", "Topic"],
        ["assignee", "Agent"], ["sessions", "Sessions"], ["place", "Stored on"], ["age", "Age"],
    ],
    projects: [["summary", "Summary"], ["progress", "Progress"], ["target", "Target"], ["place", "Stored on"]],
    todos: [["priority", "Priority"], ["place", "Stored on"], ["age", "Age"]],
};

export interface ArcDisplayProps {
    readonly page: ArcPageName;
    readonly value: ArcDisplaySettings;
    readonly onChange: (value: ArcDisplaySettings) => void;
    readonly queryUnavailableReason?: string;
    readonly groupUnavailableReason?: string | null;
    readonly availableGroups?: readonly ArcGroupBy[];
    readonly boardUnavailableReason?: string;
}

export function ArcDisplay({ page, value, onChange, queryUnavailableReason, groupUnavailableReason, availableGroups, boardUnavailableReason }: ArcDisplayProps) {
    const [open, setOpen] = useState(false);
    const desktop = useArcDesktop();
    const taskMenu = desktop && page === "tasks";
    const groupReason = groupUnavailableReason === undefined ? queryUnavailableReason : groupUnavailableReason ?? undefined;
    const root = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const placement = usePopoverPlacement(desktop && open && !taskMenu, root);
    const SelectRow = desktop ? "div" : "label";
    const groupChoices: ArcPickerChoice[] = [
        { value: "status", label: "Status" },
        ...(page === "tasks" ? [{ value: "priority", label: "Priority" }] : []),
        { value: "project", label: "Project" },
        ...(page === "tasks" ? [{ value: "epic", label: "Epic" }, { value: "assignee", label: "Agent" }, { value: "none", label: "None" }] : []),
        { value: "place", label: "Stored on" },
    ].filter((choice) => availableGroups === undefined || availableGroups.includes(choice.value as ArcGroupBy));
    const orderChoices: ArcPickerChoice[] = [
        { value: "priority", label: "Priority" },
        { value: "newest", label: "Newest" },
        { value: "due", label: taskMenu ? "Due date" : "Soonest due" },
        ...(page === "tasks" ? [{ value: "title", label: "Title" }] : []),
        { value: "oldest", label: "Oldest" },
        { value: "updated", label: "Recently updated" },
        ...(page === "projects" ? [{ value: "target", label: "Target date" }] : []),
    ];
    useEffect(() => {
        if (!open) return undefined;
        const pointer = (event: MouseEvent): void => {
            if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
        };
        const key = (event: KeyboardEvent): void => {
            if (event.key === "Escape") {
                setOpen(false);
                if (desktop) trigger.current?.focus();
            }
        };
        document.addEventListener("mousedown", pointer);
        document.addEventListener("keydown", key);
        return () => {
            document.removeEventListener("mousedown", pointer);
            document.removeEventListener("keydown", key);
        };
    }, [desktop, open]);
    return (
        <div className="arc-display" ref={root}>
            <button
                ref={trigger}
                type="button"
                className="ghost-btn"
                aria-expanded={open}
                aria-haspopup="dialog"
                onClick={() => setOpen(!open)}
            >
                {desktop && page === "tasks" && <SlidersIcon />}Display
            </button>
            {open ? <div className={desktop ? "folder-menu arc-display-popover" : "arc-display-menu"} role="dialog" aria-label="Display settings" data-popover={desktop ? "below-end" : undefined} style={desktop && !taskMenu ? placement : undefined}>
                <div className="arc-display-row arc-layout-choice">
                    {taskMenu ? <h3>Display</h3> : <span>Layout</span>}
                    <div className="arc-pills">
                        {(["list", "board"] as const).map((layout) => <button
                            key={layout}
                            type="button"
                            className="filter-pill"
                            aria-pressed={value.layout === layout}
                            disabled={layout === "board" && boardUnavailableReason !== undefined}
                            title={layout === "board" ? boardUnavailableReason : undefined}
                            onClick={() => onChange({ ...value, layout })}
                        >
                            {taskMenu && (layout === "list" ? <ListIcon /> : <ColumnsIcon />)}{layout === "list" ? "List" : "Board"}
                        </button>)}
                    </div>
                </div>
                <SelectRow className="arc-display-row">
                    <span>Group by</span>
                    <ArcChoice
                        label="Group by"
                        value={groupReason === undefined ? value.groupBy : ""}
                        display={groupReason === undefined ? groupChoices.find((choice) => choice.value === value.groupBy)?.label ?? value.groupBy : "Not available"}
                        choices={groupReason === undefined ? groupChoices : [{ value: "", label: "Not available", disabled: true }, ...groupChoices]}
                        disabled={groupReason !== undefined}
                        title={groupReason}
                        onChange={(groupBy) => onChange({ ...value, groupBy: groupBy as ArcGroupBy })}
                    />
                </SelectRow>
                <SelectRow className="arc-display-row">
                    <span>{taskMenu ? "Order by" : "Order"}</span>
                    <ArcChoice
                        label="Order"
                        value={queryUnavailableReason === undefined ? value.order : ""}
                        display={queryUnavailableReason === undefined ? orderChoices.find((choice) => choice.value === value.order)?.label ?? value.order : "Not available"}
                        choices={queryUnavailableReason === undefined ? orderChoices : [{ value: "", label: "Not available", disabled: true }, ...orderChoices]}
                        disabled={queryUnavailableReason !== undefined}
                        title={queryUnavailableReason}
                        onChange={(order) => onChange({ ...value, order: order as ArcOrder })}
                    />
                </SelectRow>
                <div className="arc-props-title">Properties</div>
                <div className="arc-pills">
                    {PROPERTIES[page].map(([key, label]) => <button
                        key={key}
                        type="button"
                        className="filter-pill"
                        aria-pressed={value.properties.includes(key)}
                        onClick={() => onChange({
                            ...value,
                            properties: value.properties.includes(key)
                                ? value.properties.filter((property) => property !== key)
                                : [...value.properties, key],
                        })}
                    >
                        {taskMenu && value.properties.includes(key) && <CheckIcon />}{label}
                    </button>)}
                </div>
            </div> : null}
        </div>
    );
}
