import { expect, test } from "bun:test";

import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import type { PaletteItem } from "../../clients/ui/src/overlays/palette.ts";
import {
    ACTIONS,
    ACTIVE,
    actionRows,
    NEEDS_ATTENTION,
    RECENTS,
    SESSIONS,
    searchKindOf,
    searchTabs,
    sessionGroups,
    sessionMatches,
    stepTab,
} from "../../clients/ui/src/overlays/search-kinds.ts";

function row(overrides: Partial<SessionRow> & { readonly id: string; readonly name: string }): SessionRow {
    return { workspace: "/Users/nash/Projects/vera", status: "idle", live: false, chat: false, ...overrides };
}

const NONE = { all: false, notes: false, artifacts: false, arc: false };
const EVERY = { all: true, notes: true, artifacts: true, arc: true };

test("@core the All tab is offered only when its flag is on, and sources only when this window can reach them", () => {
    expect(searchTabs(NONE).map((tab) => tab.kind)).toEqual(["actions", "sessions", "scheduled"]);
    expect(searchTabs({ ...NONE, all: true }).map((tab) => tab.kind)).toEqual(["all", "actions", "sessions", "scheduled"]);
    expect(searchTabs(EVERY).map((tab) => tab.kind))
        .toEqual(["all", "actions", "sessions", "notes", "artifacts", "scheduled", "tasks", "projects"]);
    expect(searchTabs({ ...NONE, arc: true }).map((tab) => tab.kind)).toEqual(["actions", "sessions", "scheduled", "tasks", "projects"]);
});

test("@core a page may name any tab but All", () => {
    expect(searchKindOf("notes")).toBe("notes");
    expect(searchKindOf("projects")).toBe("projects");
    expect(searchKindOf("all")).toBeUndefined();
    expect(searchKindOf("toString")).toBeUndefined();
    expect(searchKindOf("")).toBeUndefined();
});

test("@core arrows step through the tabs and wrap at both ends", () => {
    const tabs = searchTabs({ ...NONE, all: true });
    expect(stepTab(tabs, "all", 1)).toBe("actions");
    expect(stepTab(tabs, "scheduled", 1)).toBe("all");
    expect(stepTab(tabs, "all", -1)).toBe("scheduled");
    expect(stepTab(searchTabs(NONE), "all", 1)).toBe("sessions");
});

test("@core with no query, sessions group into needs attention, active and recents, newest recents first", () => {
    const rows = [
        row({ id: "old", name: "Old", updatedAt: 1 }),
        row({ id: "run", name: "Run", status: "working", updatedAt: 5 }),
        row({ id: "ask", name: "Ask", status: "waiting", updatedAt: 2 }),
        row({ id: "new", name: "New", updatedAt: 9 }),
        row({ id: "child", name: "Child", status: "waiting", parentId: "run" }),
    ];
    const grouped = sessionGroups(rows, 10, 5).map((entry) => [entry.item.group, entry.item.id]);
    expect(grouped).toEqual([[NEEDS_ATTENTION, "ask"], [ACTIVE, "run"], [RECENTS, "new"], [RECENTS, "old"]]);
});

test("@core recents are capped and attention rows are not", () => {
    const rows = Array.from({ length: 8 }, (_, index) => row({ id: `s${index}`, name: `S${index}`, updatedAt: index }));
    const waiting = Array.from({ length: 7 }, (_, index) => row({ id: `w${index}`, name: `W${index}`, status: "waiting" }));
    const grouped = sessionGroups([...rows, ...waiting], 10, 3);
    expect(grouped.filter((entry) => entry.item.group === RECENTS).map((entry) => entry.item.id)).toEqual(["s7", "s6", "s5"]);
    expect(grouped.filter((entry) => entry.item.group === NEEDS_ATTENTION)).toHaveLength(7);
});

test("@core a content match keeps the host's order, its first snippet and the listed status", () => {
    const matches = sessionMatches(
        [
            { agentId: "a", title: "Alpha", workspace: "/x/vera", chat: false, updatedAt: undefined, hits: [{ kind: "agent_message", snippet: "said retry twice", entryId: null }] },
            { agentId: "b", title: "Beta", workspace: "", chat: true, updatedAt: undefined, hits: [] },
        ],
        new Map([["b", "working"]]),
        0,
    );
    expect(matches.map((entry) => [entry.item.id, entry.item.group, entry.item.detail, entry.item.status, entry.item.snippet])).toEqual([
        ["a", SESSIONS, "vera", undefined, "said retry twice"],
        ["b", SESSIONS, "Chat", "working", undefined],
    ]);
});

test("@core action rows are ranked, capped and filed under Actions", () => {
    const items: PaletteItem[] = ["New session", "New chat", "Settings", "Open notes"].map((label) => ({
        id: label, label, group: "Window", detail: "", age: "", keys: [], status: undefined, fields: [label],
    }));
    const rows = actionRows(items, "new", 1);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.item.group).toBe(ACTIONS);
    expect(rows[0]!.item.label.startsWith("New")).toBe(true);
});
