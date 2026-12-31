import { useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { ChevronDownIcon, PlusIcon } from "../../components/Icons.tsx";
import type { MenuEntry } from "../../commands/menus.ts";
import type { ArcListRoute } from "../routes.ts";
import { PageTitleRow } from "../TitledPage.tsx";
import { ArcCommandMenu } from "./ArcCommandMenu.tsx";
import { ArcHeaderSlot } from "./ArcHeader.tsx";
import { ArcCreatedTaskContext } from "./create-focus.ts";
import { ArcNewTaskForm } from "./NewTaskForm.tsx";
import { ArcRecordSheet } from "./ArcRecordSheet.tsx";
import type { ArcTaskCreateSource } from "./create-source.ts";

export type ArcTabId = "Home" | "Tasks" | "Epics" | "Projects" | "Queue" | "Todos";

export interface ArcTab {
    readonly id: ArcTabId;
    readonly route: ArcListRoute;
}

export const ARC_TABS: readonly ArcTab[] = [
    { id: "Home", route: { kind: "arcHome" } },
    { id: "Tasks", route: { kind: "arcTasks" } },
    { id: "Epics", route: { kind: "arcProjects", epics: true } },
    { id: "Projects", route: { kind: "arcProjects" } },
    { id: "Queue", route: { kind: "arcTasks", queue: true } },
    { id: "Todos", route: { kind: "arcTodos" } },
];

export interface ArcPaneSwitch {
    readonly on: boolean;
    readonly toggle: () => void;
}

export interface ArcFrameProps {
    readonly route: ArcListRoute;
    // True when Arc has the whole page area; beside something else it has no heading.
    readonly fullPage: boolean;
    readonly visit?: (route: ArcListRoute) => void;
    readonly createSource?: ArcTaskCreateSource;
    // Present when Arc is in the center, where tasks can open in the right pane.
    readonly paneSwitch?: ArcPaneSwitch;
    // Receives the function that opens New task, optionally with a starting title, and the element at the right end
    // of the tab row where the shown screen puts its own button.
    readonly children: (openNewTask: (title?: string) => void, slot: HTMLElement | null) => ReactNode;
}

export function currentTabId(route: ArcListRoute): ArcTabId {
    if (route.kind === "arcHome") return "Home";
    if (route.kind === "arcTasks") return route.queue === true ? "Queue" : "Tasks";
    if (route.kind === "arcProjects") return route.epics === true ? "Epics" : "Projects";
    return "Todos";
}

export type FrameTier = "wide" | "medium" | "narrow" | "tiny";

export function frameTier(width: number | undefined): FrameTier {
    if (width === undefined || width > 610) return "wide";
    if (width > 462) return "medium";
    return width > 356 ? "narrow" : "tiny";
}

const PAGE_COLUMN = 1200;
const PAGE_PADDING = 64;
const PAGE_SCROLLBAR = 10;
const PANE_PADDING = 32;

// A full page draws the frame in a 300-space column with 8-space padding and a 2.5-space scrollbar gutter.
// The 4 spaces a side put that column back on the pane-width basis the thresholds below use.
export function fullPageWidth(width: number): number {
    const column = Math.max(0, Math.min(width - PAGE_PADDING - PAGE_SCROLLBAR, PAGE_COLUMN));
    return column + PANE_PADDING;
}

// A part of the tab row leaves it at these pane widths, in px, and below. Each fits one pixel above its number
// with the widest button and More label.
export const ROW_WIDTHS = {
    switchInRow: 756,
    largeTabs: 638,
    textButton: 560,
    todosInRow: 466,
    queueInRow: 418,
    projectsInRow: 358,
} as const;

// Tabs that move into More, by how wide the pane is.
export function tabsInMore(width: number | undefined): readonly ArcTabId[] {
    if (width === undefined || width > ROW_WIDTHS.todosInRow) return [];
    if (width > ROW_WIDTHS.queueInRow) return ["Todos"];
    if (width > ROW_WIDTHS.projectsInRow) return ["Todos", "Queue"];
    return ["Todos", "Queue", "Projects"];
}

export interface RowLayout {
    readonly switchInMore: boolean;
    readonly plusOnly: boolean;
    readonly largeTabs: boolean;
}

export function rowLayout(width: number | undefined): RowLayout {
    if (width === undefined) return { switchInMore: false, plusOnly: false, largeTabs: true };
    return {
        switchInMore: width <= ROW_WIDTHS.switchInRow,
        plusOnly: width <= ROW_WIDTHS.textButton,
        largeTabs: width > ROW_WIDTHS.largeTabs,
    };
}

const SWITCH_COMMAND = "arc.paneSwitch";
const SWITCH_LABEL = "Open tasks in right pane";
const SWITCH_HINT = "Off opens tasks in the center. On temporarily replaces the right pane.";

function PaneSwitch({ on, toggle }: ArcPaneSwitch) {
    return <button type="button" role="switch" aria-checked={on} className="arc-frame-switch" title={SWITCH_HINT} onClick={toggle}>
        <span>{SWITCH_LABEL}</span>
        <span className="arc-frame-switch-track"><span className="arc-frame-switch-knob" /></span>
    </button>;
}

function useFrameWidth(root: { readonly current: HTMLDivElement | null }): number | undefined {
    const [width, setWidth] = useState<number>();
    useEffect(() => {
        const element = root.current;
        if (element === null || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(([entry]) => {
            // A hidden pane measures 0; it keeps the width it had.
            if (entry && entry.contentRect.width > 0) setWidth(entry.contentRect.width);
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [root]);
    return width;
}

export function ArcFrame({ route, fullPage, visit, createSource, paneSwitch, children }: ArcFrameProps) {
    const root = useRef<HTMLDivElement>(null);
    const measured = useFrameWidth(root);
    const width = fullPage && measured !== undefined ? fullPageWidth(measured) : measured;
    const tier = frameTier(width);
    const layout = rowLayout(width);
    const [slot, setSlot] = useState<HTMLElement | null>(null);
    const [creating, setCreating] = useState<{ title: string } | null>(null);
    const newTaskButton = useRef<HTMLButtonElement>(null);
    const restoreNewTask = useRef(false);
    useEffect(() => {
        if (creating === null && restoreNewTask.current) {
            restoreNewTask.current = false;
            newTaskButton.current?.focus();
        }
    }, [creating]);
    const current = currentTabId(route);
    const hidden = tabsInMore(width);
    const currentHidden = hidden.includes(current);
    const visibleTabs = ARC_TABS.filter((tab) => !hidden.includes(tab.id));
    const hiddenTabs = ARC_TABS.filter((tab) => hidden.includes(tab.id));
    const canCreate = route.kind === "arcHome";
    const createUnavailable = createSource === undefined ? "Creating tasks is not available." : undefined;
    const openNewTask = (title = "") => setCreating({ title });
    // A cancelled form hands focus back to its button; a created task takes focus to its own page.
    const finish = (restoreFocus: boolean) => {
        restoreNewTask.current = restoreFocus;
        setCreating(null);
    };
    const switchInMore = paneSwitch !== undefined && layout.switchInMore;
    const tabEntries: readonly MenuEntry[] = hiddenTabs.map((tab) => ({
        kind: "item",
        label: tab.id,
        command: `arc.tab:${tab.id}`,
        checked: tab.id === current,
    }));
    const switchEntries: readonly MenuEntry[] = switchInMore
        ? [{ kind: "item", label: SWITCH_LABEL, command: SWITCH_COMMAND, checked: paneSwitch.on, title: SWITCH_HINT }]
        : [];
    const moreEntries: readonly MenuEntry[] = [...tabEntries, ...(tabEntries.length > 0 && switchInMore ? [{ kind: "separator" } as const] : []), ...switchEntries];
    const hasMore = hiddenTabs.length > 0 || switchInMore;
    const runMore = (command: string) => {
        if (command === SWITCH_COMMAND) {
            paneSwitch?.toggle();
            return;
        }
        const tab = hiddenTabs.find((item) => `arc.tab:${item.id}` === command);
        if (tab) visit?.(tab.route);
    };
    return <div className="arc-frame" ref={root} data-full-page={fullPage ? "true" : undefined}
        data-tab={current} data-tier={tier} data-tabs={layout.largeTabs ? "large" : "small"}
        data-button={layout.plusOnly ? "plus" : "text"}>
        {fullPage ? <div className="page-titled arc-frame-title"><div className="page-inner"><PageTitleRow title="Arc" /></div></div> : null}
        <h2 className="arc-visually-hidden">{current}</h2>
        <div className="arc-frame-content">
            <div className="arc-frame-row">
                <nav className="arc-frame-tabs" aria-label="Arc">
                    {visibleTabs.map((tab) => <button key={tab.id} type="button" aria-current={tab.id === current ? "page" : undefined}
                        onClick={() => visit?.(tab.route)}>{tab.id}</button>)}
                    {hasMore ? <ArcCommandMenu label={currentHidden ? `More, ${current}` : "More"}
                        className={currentHidden ? "arc-frame-more current" : "arc-frame-more"} entries={moreEntries} onRun={runMore}>
                        {currentHidden ? current : "More"}<ChevronDownIcon />
                    </ArcCommandMenu> : null}
                </nav>
                <div className="arc-frame-end">
                    {paneSwitch !== undefined && !switchInMore ? <PaneSwitch {...paneSwitch} /> : null}
                    {canCreate ? <button ref={newTaskButton} className="solid-btn arc-frame-new" type="button"
                        disabled={createUnavailable !== undefined || creating !== null} title={createUnavailable ?? "New task"}
                        onClick={() => openNewTask()}><PlusIcon /><span>New task</span></button> : null}
                    <div className="arc-frame-slot" ref={setSlot} />
                </div>
            </div>
            <ArcHeaderSlot.Provider value={null}>
                <div className="arc-frame-body">{children(openNewTask, slot)}</div>
            </ArcHeaderSlot.Provider>
        </div>
        {creating !== null && createSource !== undefined ? <ArcNewTaskSheet source={createSource} title={creating.title} finish={finish} /> : null}
    </div>;
}

interface ArcNewTaskSheetProps {
    readonly source: ArcTaskCreateSource;
    readonly title: string;
    readonly finish: (restoreFocus: boolean) => void;
}

// Created tasks open as they do from the list screens.
function ArcNewTaskSheet({ source, title, finish }: ArcNewTaskSheetProps) {
    const created = useContext(ArcCreatedTaskContext);
    return <ArcRecordSheet title="New task" close={() => {
        if (!document.querySelector('.arc-create-form button[type="submit"]:disabled')) finish(true);
    }}>
        <ArcNewTaskForm
            source={source}
            initialTitle={title}
            onCreated={(id, focus) => {
                finish(false);
                created?.(id, focus);
            }}
            onRefresh={() => undefined}
            onCancel={() => finish(true)}
        />
    </ArcRecordSheet>;
}
