import { describe, expect, test } from "bun:test";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ArcChoice } from "../../clients/ui/src/pages/arc/ArcChoice.tsx";
import type { ArcPickerChoice } from "../../clients/ui/src/pages/arc/ArcPicker.tsx";
import { ArcBoardController } from "../../clients/ui/src/pages/arc/board-controller.ts";
import { ArcPageController, type ArcPageClock, type ArcPageVisibility } from "../../clients/ui/src/pages/arc/page-controller.ts";
import { ArcRequestBudget } from "../../clients/ui/src/pages/arc/request-budget.ts";
import {
    ArcTaskFilters,
    DEFAULT_ARC_TASK_FILTER,
    patchArcTaskOptions,
    resetArcTaskFilterTargets,
    snapshotArcTaskFilter,
    type ArcTaskListOptions,
} from "../../clients/ui/src/pages/arc/TaskFilters.tsx";
import { defaultArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";
import { ARC_STALE_AFTER_MS } from "../../clients/ui/src/state/frameBudget.ts";

interface TestProps {
    children?: ReactNode;
    "aria-label"?: string;
    label?: string;
    choices?: readonly ArcPickerChoice[];
    onChange?: ((event: { target: { value: string } }) => void) | ((value: string) => void);
    onClick?: () => void;
}

function elements(node: ReactNode): ReactElement<TestProps>[] {
    if (!isValidElement(node)) return Array.isArray(node) ? node.flatMap(elements) : [];
    const element = node as ReactElement<TestProps>;
    return [element, ...Children.toArray(element.props.children).flatMap(elements)];
}

class Clock implements ArcPageClock {
    setInterval(): unknown { return 1; }
    clearInterval(): void {}
    setTimeout(): unknown { return 1; }
    clearTimeout(): void {}
}

const visibility: ArcPageVisibility = { isVisible: () => true, subscribe: () => () => {} };
async function flush(): Promise<void> {
    for (let index = 0; index < 40; index++) await Promise.resolve();
}

describe("Arc task filters", () => {
    test("@core each control sends the corresponding query option", () => {
        let filter: ArcTaskListOptions = { ...DEFAULT_ARC_TASK_FILTER };
        let place = "";
        let cleared = 0;
        let saved = 0;
        const view = () => ArcTaskFilters({
            filter, place,
            choices: {
                places: ["mbp"],
                projects: [{ value: 7, label: "Seven" }, { value: "7", label: "Named seven" }],
                assignees: ["Crow"],
                sessions: [{ id: "sail-1", title: "Sail at dawn" }],
            },
            onChange: (value) => { filter = value; },
            onPlaceChange: (value) => { place = value; },
            onClear: () => { cleared++; },
            onSave: () => { saved++; },
        });
        const change = (label: string, value: string) => {
            const node = elements(view()).find((element) => element.props["aria-label"] === label || element.type === ArcChoice && element.props.label === label);
            expect(node).toBeDefined();
            if (node!.type === ArcChoice) (node!.props.onChange as (value: string) => void)(value);
            else (node!.props.onChange as (event: { target: { value: string } }) => void)({ target: { value } });
        };
        const click = (text: string) => {
            const node = elements(view()).find((element) => element.type === "button" && element.props.children === text);
            expect(node).toBeDefined();
            node!.props.onClick!();
        };
        change("Search tasks", "treasure");
        change("Project", "number:7");
        change("Status", "in_progress");
        change("Priority", "3");
        change("Assignee", "name:Crow");
        change("Comment kind", "kind:finding");
        change("Session", "sail-1");
        change("Topic", "map");
        click("Open only");
        click("Overdue");
        click("Stale");
        click("Created by me");
        expect(filter).toEqual({
            openOnly: true,
            q: "treasure",
            project: 7,
            status: "in_progress",
            maxPriority: 3,
            assignee: "Crow",
            commentKind: "finding",
            session: "sail-1",
            topic: "map",
            overdue: true,
            staleAfterMs: 600_000,
            createdByMe: true,
        });
        expect(ARC_STALE_AFTER_MS).toBe(600_000);
        click("Open only");
        expect(filter.openOnly).toBeUndefined();
        click("Open only");
        expect(filter.openOnly).toBe(true);
        change("Project", "name:7");
        expect(filter.project).toBe("7");
        change("Project", "none:");
        expect(filter.project).toBeNull();
        change("Assignee", "unassigned:");
        expect(filter.assignee).toBeNull();
        change("Comment kind", "kind:");
        expect(filter.commentKind).toBe("");
        change("Session", "");
        expect("session" in filter).toBe(false);
        const placeControl = elements(view()).find((element) => element.type === ArcChoice && element.props.label === "Stored on");
        expect(placeControl).toBeDefined();
        (placeControl!.props.onChange as unknown as (value: string) => void)("mbp");
        expect(place).toBe("mbp");
        expect("place" in filter).toBe(false);
        click("Clear");
        click("Save");
        expect(cleared).toBe(1);
        expect(saved).toBe(1);
    });

    test("@core a filter change resets both controller targets", () => {
        const calls: { target: string; filter: ArcTaskListOptions }[] = [];
        const filter: ArcTaskListOptions = { openOnly: true, project: 7, session: "sail-1" };
        resetArcTaskFilterTargets(filter, {
            list: { setQuery: (value) => { calls.push({ target: "list", filter: value }); } },
            board: { setFilter: (value) => { calls.push({ target: "board", filter: value }); } },
        });
        expect(calls).toEqual([{ target: "list", filter }, { target: "board", filter }]);
    });

    test("@core a changed filter clears list and board page histories", async () => {
        const clock = new Clock();
        const budget = new ArcRequestBudget();
        const countQueries: ArcTaskListOptions[] = [];
        const listQueries: ArcTaskListOptions[] = [];
        const fetch = async ({ query, cursor }: { query: ArcTaskListOptions; cursor: string | null }) => {
            listQueries.push(query);
            return { items: [cursor ?? "first"], nextCursor: cursor === null ? "next" : null };
        };
        const list = new ArcPageController({
            query: { openOnly: true } as ArcTaskListOptions,
            fetch, visibility, clock, budget, samePage: () => false, sameError: Object.is,
        });
        const board = new ArcBoardController<string, string, ArcTaskListOptions, ArcTaskListOptions>({
            filter: { openOnly: true }, visibility, clock, budget,
            count: async ({ query }) => {
                countQueries.push(query);
                return { groups: [{ key: "ready", count: 2 }], nextCursor: null };
            },
            list: fetch,
            groupQuery: (filter) => filter,
            samePage: () => false,
            sameError: Object.is,
        });
        list.start();
        board.start();
        await flush();
        board.setVisible(["ready"], { key: "ready" });
        await flush();
        const oldColumn = board.getState().columns[0]!.controller!;
        list.next();
        oldColumn.next();
        await flush();
        expect(list.getState().backCount).toBe(1);
        expect(oldColumn.getState().backCount).toBe(1);
        const next: ArcTaskListOptions = { openOnly: true, status: "ready" };
        resetArcTaskFilterTargets(next, { list, board });
        await flush();
        expect(list.getState().cursor).toBeNull();
        expect(list.getState().backCount).toBe(0);
        expect(board.getState().columns[0]!.controller).toBeNull();
        expect(countQueries.at(-1)).toEqual(next);
        expect(listQueries.at(-1)).toEqual(next);
        board.setVisible(["ready"], { key: "ready" });
        await flush();
        const nextColumn = board.getState().columns[0]!.controller!;
        expect(nextColumn).not.toBe(oldColumn);
        expect(nextColumn.getState().cursor).toBeNull();
        expect(nextColumn.getState().backCount).toBe(0);
        board.dispose();
        list.dispose();
    });

    test("@core session choices are injected and controls remain enabled", () => {
        const props = {
            filter: { ...DEFAULT_ARC_TASK_FILTER }, place: "", onChange: () => {},
            onPlaceChange: () => {}, onClear: () => {}, onSave: () => {},
        };
        const empty = renderToStaticMarkup(<ArcTaskFilters {...props} />);
        expect(empty).toContain('aria-label="Session"');
        expect(empty).not.toContain("disabled=");
        expect(empty).not.toContain("Has files");
        expect(empty).not.toContain("sail-1");
        const populated = ArcTaskFilters({ ...props, choices: { sessions: [{ id: "sail-1", title: "Sail at dawn" }] } });
        const session = elements(populated).find((element) => element.type === ArcChoice && element.props.label === "Session");
        expect(session?.props.choices).toContainEqual({ value: "sail-1", label: "Sail at dawn" });
    });

    test("selected saved values remain selectable before choices load", () => {
        let filter: ArcTaskListOptions = { project: 7, assignee: "Crow", session: "sail-1" };
        const view = () => ArcTaskFilters({
            filter, place: "", onChange: (value) => { filter = value; },
            onPlaceChange: () => {}, onClear: () => {}, onSave: () => {},
        });
        for (const [label, value] of [["Project", "number:7"], ["Assignee", "name:Crow"], ["Session", "sail-1"]]) {
            const node = elements(view()).find((element) => element.type === ArcChoice && element.props.label === label);
            expect(node).toBeDefined();
            expect(node!.props.choices?.some((choice) => choice.value === value)).toBe(true);
            (node!.props.onChange as (value: string) => void)(value!);
        }
        expect(filter).toEqual({ project: 7, assignee: "Crow", session: "sail-1" });
    });

    test("@core a saved filter is a snapshot of options and display", () => {
        const filter: ArcTaskListOptions = { q: "treasure", openOnly: true, session: "sail-1", overdue: true };
        const display = { ...defaultArcDisplay("tasks"), layout: "board" as const, groupBy: "project" as const };
        const saved = snapshotArcTaskFilter("  Compass  ", filter, display);
        filter.q = "changed";
        (display.properties as string[]).push("summary");
        expect(saved).toEqual({
            name: "Compass",
            filter: { q: "treasure", openOnly: true, session: "sail-1", overdue: true },
            display: { ...display, properties: display.properties.slice(0, -1) },
        });
        expect(patchArcTaskOptions(saved.filter, { q: undefined, session: undefined })).toEqual({ openOnly: true, overdue: true });
    });
});
