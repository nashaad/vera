import { afterEach, describe, expect, test } from "bun:test";

import { SessionPanes } from "../../clients/desktop/src/session-panes.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { registerSessionCommands, SESSION_COMMANDS } from "../../clients/ui/src/commands/session-commands.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { clearActiveSession, publishActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import {
    collectChanges,
    currentTurnChecklist,
    fileFolder,
    fileName,
    lastTurn,
    latestChecklist,
    MAX_CHANGED_FILES,
} from "../../clients/ui/src/session/changes.ts";
import { contextSegments, contextSummarySegments } from "../../clients/ui/src/session/ContextPill.tsx";
import { contextBreakdown, contextRows } from "../../clients/ui/src/views/context-data.ts";
import { conversationText } from "../../clients/ui/src/session/conversationText.ts";
import { offerDraft, takeDraft } from "../../clients/ui/src/session/drafts.ts";
import type { Block, ContextState, Presentation, ToolsBlock } from "../../clients/ui/src/session/model.ts";
import { quoteReply } from "../../clients/ui/src/session/quote.ts";
import { closeSessionSheet, openedSessionSheet } from "../../clients/ui/src/session/sessionSheets.ts";
import { childRows, runningChildCount, unlistedChildTitles } from "../../clients/ui/src/session/subagents.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";

function diffCall(path: string, patch: string, scratch = false): ToolsBlock["calls"][number] {
    const added = patch.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
    const removed = patch.split("\n").filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
    const presentation: Presentation = { kind: "diff", diff: { path, patch, added, removed, scratch } };
    return { tool: "edit", title: `Edit ${path}`, args: {}, state: "done", presentation };
}

function tools(key: string, calls: ToolsBlock["calls"]): ToolsBlock {
    return { kind: "tools", key, calls, active: false };
}

function row(id: string, overrides: Partial<SessionRow> = {}): SessionRow {
    return { id, name: id, workspace: "/work", status: "idle", live: true, chat: false, ...overrides };
}

describe("changed files", () => {
    test("@core edits to one file merge into one entry in first-touched order", () => {
        const blocks: Block[] = [
            tools("a", [diffCall("/work/src/a.ts", "@@\n+one\n-two"), diffCall("/work/b.ts", "@@\n+x")]),
            { kind: "text", key: "t", text: "done" },
            tools("b", [diffCall("/work/src/a.ts", "@@\n+three")]),
        ];
        const changes = collectChanges(blocks);
        expect(changes.map((change) => change.path)).toEqual(["/work/src/a.ts", "/work/b.ts"]);
        expect(changes[0]).toMatchObject({ added: 2, removed: 1, patches: ["@@\n+one\n-two", "@@\n+three"] });
    });

    test("the list stops at its cap but keeps adding to files already in it", () => {
        const calls = Array.from({ length: MAX_CHANGED_FILES + 5 }, (_, index) => diffCall(`/f/${index}.ts`, "+a"));
        const changes = collectChanges([tools("a", calls), tools("b", [diffCall("/f/0.ts", "+b")])]);
        expect(changes).toHaveLength(MAX_CHANGED_FILES);
        expect(changes[0]?.added).toBe(2);
    });

    test("the last turn is everything after the newest prompt", () => {
        const blocks: Block[] = [
            { kind: "user", key: "u1", text: "first" },
            tools("a", [diffCall("/a", "+a")]),
            { kind: "user", key: "u2", text: "second" },
            tools("b", [diffCall("/b", "+b")]),
        ];
        expect(lastTurn(blocks).map((block) => block.key)).toEqual(["b"]);
        expect(lastTurn([tools("c", [])]).map((block) => block.key)).toEqual(["c"]);
    });

    test("the plan is the newest checklist any call wrote", () => {
        const checklist = (title: string): Presentation => ({
            kind: "checklist",
            checklist: { path: "/plan.md", title, items: [{ text: "step", done: false, justDone: false }] },
        });
        const call = (title: string): ToolsBlock["calls"][number] => ({
            tool: "write",
            title: "Write plan",
            args: {},
            state: "done",
            presentation: checklist(title),
        });
        expect(latestChecklist([tools("a", [call("old")]), tools("b", [call("new")])])?.title).toBe("new");
        expect(latestChecklist([tools("a", [diffCall("/a", "+a")])])).toBeUndefined();
    });

    test("@core a new turn without a checklist does not reuse completed-row emphasis", () => {
        const checklist = { path: "/plan.md", title: "Plan", items: [{ text: "Done", done: true, justDone: true }] };
        const call: ToolsBlock["calls"][number] = { tool: "write", title: "Plan", args: {}, state: "done", presentation: { kind: "checklist", checklist } };
        const oldTurn: Block[] = [{ kind: "user", key: "u1", text: "first" }, tools("plan", [call])];
        expect(currentTurnChecklist(oldTurn)).toBe(checklist);
        const newTurn: Block[] = [...oldTurn, { kind: "user", key: "u2", text: "next" }];
        expect(latestChecklist(newTurn)).toBe(checklist);
        expect(currentTurnChecklist(newTurn)).toBeUndefined();
        expect(currentTurnChecklist([tools("unknown", [call])])).toBeUndefined();
    });

    test("paths read as a name plus a folder relative to the session folder", () => {
        expect(fileName("/work/src/a.ts")).toBe("a.ts");
        expect(fileFolder("/work/src/deep/a.ts", "/work")).toBe("src/deep");
        expect(fileFolder("/work/a.ts", "/work")).toBe("");
        expect(fileFolder("/elsewhere/a.ts", "/work")).toBe("/elsewhere");
    });
});

describe("context segments", () => {
    const context = (overrides: Partial<ContextState>): ContextState => ({
        tokens: 1000,
        estimated: false,
        components: [
            { kind: "prompt_contribution", id: "p1", source: "core", displayName: "System prompt", estimatedTokens: 200 },
            { kind: "prompt_contribution", id: "p2", source: "core", displayName: "System prompt", estimatedTokens: 100 },
            { kind: "prompt_contribution", id: "host.skills", source: "skill", displayName: "Skills", estimatedTokens: 50 },
            { kind: "tool_schema", id: "t1", owner: "core", source: "core", displayName: "read", estimatedTokens: 150 },
            { kind: "message", id: "m1", source: "user", displayName: "You", estimatedTokens: 300 },
        ],
        ...overrides,
    });

    test("@core context categories and the measured rest precede free space", () => {
        const segments = contextSegments(context({ capacity: 4000 }));
        expect(segments.map((segment) => [segment.label, segment.tokens])).toEqual([
            ["Skills", 50],
            ["System tools", 150],
            ["Messages", 300],
            ["System prompt", 300],
            ["Other", 200],
            ["Free space", 3000],
        ]);
    });

    test("summary and watch fallback use the same rows as the view", () => {
        const state = context({ capacity: 4000, triggerTokens: 3000 });
        const categories = contextBreakdown(state).categories.map(({ label, tokens, items }) => ({ label, tokens, count: items.length }));
        const sharedRows = (rows: ReturnType<typeof contextRows>) => rows.map(({ label, tokens, tone }) => ({ label, tokens, tone }));
        expect(sharedRows(contextSegments(state))).toEqual(sharedRows(contextRows(contextBreakdown(state))));
        expect(sharedRows(contextSummarySegments(state, categories))).toEqual(sharedRows(contextRows(contextBreakdown(state, categories))));
        expect(sharedRows(contextSummarySegments(state, categories))).toEqual(sharedRows(contextSegments(state)));
    });

    test("without a capacity there is no free space, and no Other when the parts cover the total", () => {
        const segments = contextSegments(context({ tokens: 800 }));
        expect(segments.map((segment) => segment.label)).toEqual(["Skills", "System tools", "Messages", "System prompt"]);
    });

    test("older measurements with the old titles show the repo words", () => {
        const segments = contextSegments({
            tokens: 150,
            estimated: false,
            components: [
                { kind: "prompt_contribution", id: "core.project-instructions", source: "core", displayName: "Project instructions", estimatedTokens: 100 },
                { kind: "prompt_contribution", id: "core.project-rules", source: "core", displayName: "Project rules", estimatedTokens: 50 },
            ],
        });
        expect(segments.map((segment) => [segment.label, segment.tokens])).toEqual([
            ["Repo instructions", 100],
            ["Repo rules", 50],
        ]);
    });
});

describe("drafts", () => {
    test("a draft is taken once", () => {
        offerDraft("agent-1", "edit me");
        expect(takeDraft("agent-1")).toBe("edit me");
        expect(takeDraft("agent-1")).toBeUndefined();
    });

    test("only the newest sixteen drafts are kept", () => {
        for (let index = 0; index < 20; index += 1) offerDraft(`cap-${index}`, `text ${index}`);
        expect(takeDraft("cap-0")).toBeUndefined();
        expect(takeDraft("cap-3")).toBeUndefined();
        expect(takeDraft("cap-4")).toBe("text 4");
        expect(takeDraft("cap-19")).toBe("text 19");
    });
});

describe("subagents", () => {
    const rows = [
        row("a", { parentId: "p" }),
        row("b", { parentId: "p", status: "waiting" }),
        row("c", { parentId: "x", status: "working" }),
    ];

    test("children list running ones first", () => {
        expect(childRows(rows, "p").map((child) => child.id)).toEqual(["b", "a"]);
    });

    test("the running count takes the larger of the listing and the session's own children", () => {
        expect(runningChildCount(rows, "p", undefined)).toBe(1);
        // Another conversation's running child does not raise this session's count.
        expect(runningChildCount(rows, "p", { running: 3, children: [], hasParent: false })).toBe(1);
        expect(runningChildCount(rows, "p", { running: 3, children: ["one", "two"], hasParent: false })).toBe(2);
    });

    test("titles the listing does not carry are reported once each", () => {
        const background = { running: 3, children: ["a", "late", "late"], hasParent: false };
        expect(unlistedChildTitles(background, rows)).toEqual(["late"]);
    });

    test("a title cut untrimmed at a space still matches the trimmed row name", () => {
        const listed = [{ ...rows[0]!, name: "Implement mbp-376: a configurable center tab limit on" }];
        const background = { running: 1, children: ["Implement mbp-376: a configurable center tab limit on "], hasParent: false };
        expect(unlistedChildTitles(background, listed)).toEqual([]);
    });
});

describe("session commands", () => {
    afterEach(() => {
        closeSessionSheet();
        clearActiveSession("agent");
    });

    test("@core sheet commands open their sheet only while a session page is open", () => {
        const registry = new CommandRegistry();
        registerSessionCommands(registry);
        registry.execute(SESSION_COMMANDS.rewind);
        expect(openedSessionSheet()).toBeUndefined();
        publishActiveSession({
            bridge: {} as DesktopBridge,
            agentId: "agent",
            contentId: "agent",
            pane: "main" as const,
            title: "Title",
            chat: false,
            watch: initialWatch("agent"),
            send: () => undefined,
            start: () => undefined,
        });
        registry.execute(SESSION_COMMANDS.rewind);
        expect(openedSessionSheet()).toBe("rewind");
    });

    test("@core compact sends one request at once and none while a compaction runs", () => {
        const registry = new CommandRegistry();
        registerSessionCommands(registry);
        const sent: string[] = [];
        const session = {
            bridge: {} as DesktopBridge,
            agentId: "agent",
            contentId: "agent",
            pane: "main" as const,
            title: "Title",
            chat: false,
            watch: initialWatch("agent"),
            send: (line: string) => sent.push(line),
            start: () => undefined,
        };
        publishActiveSession(session);
        registry.execute(SESSION_COMMANDS.compact);
        expect(openedSessionSheet()).toBeUndefined();
        expect(sent.map((line) => JSON.parse(line).type)).toEqual(["compact"]);
        publishActiveSession({ ...session, watch: { ...session.watch, compaction: { phase: "started" } } });
        registry.execute(SESSION_COMMANDS.compact);
        expect(sent).toHaveLength(1);
    });

    test("a reply quotes into the open session's composer as Markdown", () => {
        const registry = new CommandRegistry();
        registerSessionCommands(registry);
        registry.execute(SESSION_COMMANDS.quote, "Ahoy");
        expect(takeDraft("agent")).toBeUndefined();
        publishActiveSession({
            bridge: {} as DesktopBridge,
            agentId: "agent",
            contentId: "agent",
            pane: "main" as const,
            title: "Title",
            chat: false,
            watch: initialWatch("agent"),
            send: () => undefined,
            start: () => undefined,
        });
        registry.execute(SESSION_COMMANDS.quote, "  ");
        expect(takeDraft("agent")).toBeUndefined();
        registry.execute(SESSION_COMMANDS.quote, "The crow keeps the map.\n\nThe gold is under the mast.\n");
        expect(takeDraft("agent")).toBe("> The crow keeps the map.\n>\n> The gold is under the mast.\n\n");
        expect(quoteReply("one\r\ntwo")).toBe("> one\n> two\n\n");
    });

    test("the conversation copies as Markdown prompts and replies without tool work", () => {
        const blocks: Block[] = [
            { kind: "user", key: "u", text: "Fix the bug" },
            tools("a", [diffCall("/a", "+a")]),
            { kind: "text", key: "t", text: "Fixed." },
        ];
        expect(conversationText("Bug", blocks)).toBe("# Bug\n\n## You\n\nFix the bug\n\n## Vera\n\nFixed.\n");
    });
});

describe("the shell's watch panes", () => {
    test("@core the main and subagent panes each have their own pipe, and a name that is no pane has none", () => {
        const panes = new SessionPanes(() => {}, () => false);
        const main = panes.get("main");
        expect(panes.get("companion")).toBeUndefined();
        const subagent = panes.get("subagent");
        expect(new Set([main, subagent]).size).toBe(2);
        expect(panes.get("subagent")).toBe(subagent);
        expect(panes.get("elsewhere")).toBeUndefined();
        panes.close();
    });
});
