import { expect, test } from "bun:test";

import { ARC_HOME_TITLES, isDefaultOrder, moveSection } from "../../clients/ui/src/pages/arc/home/section-order.ts";
import { formatAge } from "../../clients/ui/src/pages/arc/home/HomeSummary.tsx";
import { priorityCountsOf } from "../../clients/ui/src/pages/arc/home/use-home-data.ts";
import { ARC_HOME_SECTIONS, DEFAULT_ARC_HOME_SETTINGS, parseArcHomeSettings } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import { waitingCount } from "../../clients/ui/src/pages/arc/home/section-counts.ts";
import { report } from "./arc-home-fixtures.ts";

test("arc home moves a section before or after a named section", () => {
    expect(moveSection(ARC_HOME_SECTIONS, "warnings", "suggested", "after")).toEqual(["dependencies", "suggested", "warnings", "priorities"]);
    expect(moveSection(ARC_HOME_SECTIONS, "priorities", "warnings", "before")).toEqual(["priorities", "warnings", "dependencies", "suggested"]);
    expect(moveSection(ARC_HOME_SECTIONS, "warnings", "priorities", "after")).toEqual(["dependencies", "suggested", "priorities", "warnings"]);
});

test("arc home ignores a move onto itself", () => {
    expect(moveSection(ARC_HOME_SECTIONS, "suggested", "suggested", "after")).toEqual([...ARC_HOME_SECTIONS]);
});

test("arc home reports the default order only when it is unchanged", () => {
    expect(isDefaultOrder(DEFAULT_ARC_HOME_SETTINGS.order)).toBe(true);
    expect(isDefaultOrder(moveSection(ARC_HOME_SECTIONS, "priorities", "warnings", "before"))).toBe(false);
});

test("arc home gives every section a title", () => {
    for (const section of ARC_HOME_SECTIONS) expect(ARC_HOME_TITLES[section].length).toBeGreaterThan(0);
});

test("arc home ages an assessment in minutes, hours and days", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    expect(formatAge("2026-12-20T11:59:30Z", now)).toBe("Assessed just now");
    expect(formatAge("2026-12-20T11:15:00Z", now)).toBe("Assessed 45m ago");
    expect(formatAge("2026-12-20T09:00:00Z", now)).toBe("Assessed 3h ago");
    expect(formatAge("2026-12-18T12:00:00Z", now)).toBe("Assessed 2d ago");
});

test("arc home counts open tasks by priority, with no priority as 0", () => {
    const counts = priorityCountsOf([
        { key: "1", count: 3 },
        { key: null, count: 2 },
        { key: "", count: 1 },
        { key: "3", count: 4 },
    ]);
    expect(counts.get(1)).toBe(3);
    expect(counts.get(0)).toBe(3);
    expect(counts.get(3)).toBe(4);
    expect(counts.get(2)).toBeUndefined();
});

test("arc home falls back to the default order for a saved order with an unknown section", () => {
    expect(parseArcHomeSettings({ order: ["warnings", "invented"], open: [] })?.order).toEqual(DEFAULT_ARC_HOME_SETTINGS.order);
});

test("arc home drops a retired section name and keeps the order of the others", () => {
    const retired = parseArcHomeSettings({ order: ["priorities", "sources", "warnings", "dependencies", "suggested"], open: ["sources", "warnings"] });
    expect(retired?.order).toEqual(["priorities", "warnings", "dependencies", "suggested"]);
    expect(retired?.open).toEqual(["warnings"]);
    expect(isDefaultOrder(retired?.order ?? [])).toBe(false);
});

test("arc home offers no reset when the only difference was a retired section name", () => {
    const retired = parseArcHomeSettings({ order: ["sources", "warnings", "dependencies", "suggested", "priorities"], open: ["sources"] });
    expect(retired?.order).toEqual(DEFAULT_ARC_HOME_SETTINGS.order);
    expect(isDefaultOrder(retired?.order ?? [])).toBe(true);
});

test("arc home keeps a saved right-pane switch as it was saved", () => {
    expect(parseArcHomeSettings({ order: [], open: [], openInRightPane: true })?.openInRightPane).toBe(true);
    expect(parseArcHomeSettings({ order: [], open: [], openInRightPane: false })?.openInRightPane).toBe(false);
});

test("arc home reads a right-pane switch that is not a boolean, or is missing, as the default on", () => {
    expect(parseArcHomeSettings({ order: [], open: [], openInRightPane: "yes" })?.openInRightPane).toBe(true);
    expect(parseArcHomeSettings({ order: [], open: [], openInRightPane: 1 })?.openInRightPane).toBe(true);
    expect(parseArcHomeSettings({ order: [], open: [] })?.openInRightPane).toBe(true);
});

function chain(tasks: string[]) {
    return { tasks, others: [], waiting: tasks.length - 1 };
}

test("waiting counts a task in two chains once", () => {
    const chains = [chain(["mbp-1", "mbp-2"]), chain(["mbp-3", "mbp-2"])];
    expect(waitingCount(report({ chains }))).toBe(1);
});

test("waiting counts the first task of one chain once when it is a later step of another", () => {
    const chains = [chain(["mbp-1", "mbp-2"]), chain(["mbp-3", "mbp-1"])];
    expect(waitingCount(report({ chains }))).toBe(2);
});

test("waiting counts a task in a chain and waiting on outside work once", () => {
    const chains = [chain(["mbp-1", "mbp-2"])];
    const outside = [{ id: "todo-9", waiting: ["mbp-2"] }];
    expect(waitingCount(report({ chains, outside }))).toBe(1);
});
