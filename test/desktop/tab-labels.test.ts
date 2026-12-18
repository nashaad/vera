import { expect, test } from "bun:test";

import { distinctTabLabels, artifactsTabLabel, artifactsPlace, chatTabLabel, baseTabLabel } from "../../clients/ui/src/workbench/tab-labels.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import type { ResolvedTab } from "../../clients/ui/src/layout/resolve.ts";

const ARTIFACTS = "/x/vera.artifacts/artifacts";

function row(id: string, name: string): SessionRow {
    return { id, name, workspace: "", status: "idle", live: false, chat: false };
}

test("@core an Artifacts place names its artifact, its session, or neither", () => {
    expect(artifactsPlace(`${ARTIFACTS}?session=s1&artifact=plan.md`)).toEqual({ session: "s1", artifact: "plan.md" });
    expect(artifactsPlace(`${ARTIFACTS}?session=s1`)).toEqual({ session: "s1" });
    expect(artifactsPlace(ARTIFACTS)).toEqual({});
    expect(artifactsPlace("/x/vera.notes/notes?note=n1")).toBeUndefined();
    expect(artifactsPlace(undefined)).toBeUndefined();
});

test("@core an Artifacts tab shows the artifact name, else the session title, else the page label", () => {
    const rows = [row("s1", "Launch plan")];
    expect(artifactsTabLabel(`${ARTIFACTS}?session=s1&artifact=plan.md`, rows)).toBe("plan.md");
    expect(artifactsTabLabel(`${ARTIFACTS}?session=s1`, rows)).toBe("Launch plan");
    expect(artifactsTabLabel(`${ARTIFACTS}?session=s2`, rows)).toBe("s2");
    expect(artifactsTabLabel(ARTIFACTS, rows)).toBeUndefined();
});

test("@core a session with a blank name reads as its short id", () => {
    expect(artifactsTabLabel(`${ARTIFACTS}?session=abcdef1234`, [row("abcdef1234", "  ")])).toBe("abcdef12");
});

test("@core a host-minted id reads as its nickname and first four hex", () => {
    const id = "sable-delta-5e6dd43d8a1f4c2e";
    expect(artifactsTabLabel(`${ARTIFACTS}?session=${id}`, [row(id, "")])).toBe("sable-delta-5e6d");
});

test("@core a chat label prefers the published title, then the current name, then the saved title", () => {
    expect(chatTabLabel("Live", "Row", "Saved")).toBe("Live");
    expect(chatTabLabel(undefined, "Row", "Saved")).toBe("Row");
    expect(chatTabLabel(" ", undefined, "Saved")).toBe("Saved");
    expect(chatTabLabel(undefined, undefined, undefined)).toBeUndefined();
});

test("@core repeated labels are numbered in strip order and never collide", () => {
    const labels = distinctTabLabels([
        { id: "a", label: "Chat" },
        { id: "b", label: "Chat" },
        { id: "c", label: "Chat (2)" },
        { id: "d", label: "Chat" },
        { id: "e", label: "Plan" },
    ]);
    expect([...labels.entries()]).toEqual([
        ["a", "Chat"],
        ["b", "Chat (3)"],
        ["c", "Chat (2)"],
        ["d", "Chat (4)"],
        ["e", "Plan"],
    ]);
    expect(new Set(labels.values()).size).toBe(labels.size);
});

test("@core a chat tab that was never shown reads its saved session title, not the container name", () => {
    const tab = {
        id: "tab.c2",
        container: { id: "core.chat", title: "Chat", icon: "chat", location: "center", generated: false, hidden: false, views: [], shown: true, tabCount: 0, maxTabs: undefined },
    } as unknown as ResolvedTab;
    const label = baseTabLabel(tab, {
        published: {},
        place: () => undefined,
        chats: new Map(),
        saved: new Map([["tab.c2", { kind: "session", agentId: "s9", title: "Beta topic", chat: false }]]),
        rows: [],
    });
    expect(label).toBe("Beta topic");
});
