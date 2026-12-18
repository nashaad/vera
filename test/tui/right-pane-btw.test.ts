import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRenderer } from "@opentui/core/testing";
import { TuiHostedSidebarAgent } from "../../clients/tui/hosted-sidebar-agent.ts";
import { confirmAndCloseBtw, restoreRightPane, updateRightPaneChatTitle } from "../../clients/tui/main/right-pane.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { loadTuiRightPaneLayout, restoreTuiRightPaneState, saveTuiRightPaneLayout, snapshotTuiRightPane } from "../../clients/tui/right-pane-persistence.ts";
import { TuiRightPaneState } from "../../clients/tui/right-pane-state.ts";
import { createTuiRightPaneTabs } from "../../clients/tui/right-pane-tabs.ts";
import { FALLBACK_TUI_THEME } from "../../clients/tui/theme.ts";
import { INCLUDED_SIDEBAR_CHAT } from "../../src/extensions/included-sidebar-chat.ts";
import { AgentAttachError } from "../../src/host/attached-client.ts";

const metadata = {
    owner: INCLUDED_SIDEBAR_CHAT.owner,
    mention: INCLUDED_SIDEBAR_CHAT.mention,
    statusLabel: INCLUDED_SIDEBAR_CHAT.modeLabel,
    attachmentLifetime: INCLUDED_SIDEBAR_CHAT.attachmentLifetime,
};

function client(agentId: string) {
    let listener: ((title: string | undefined) => void) | undefined;
    return {
        agentId,
        onSessionTitle(next: (title: string | undefined) => void) { listener = next; return () => { listener = undefined; }; },
        emit(title: string | undefined) { listener?.(title); },
        async send() {},
        receive: () => new Promise<never>(() => {}),
        async detach() {},
        close() {},
    };
}

test("host titles update both rendered tabs and are recovered after restoring the saved layout", async () => {
    const setup = await createTestRenderer({ width: 70, height: 2 });
    const view = createTuiRightPaneTabs({ renderer: setup.renderer, theme: FALLBACK_TUI_THEME, onSelect() {}, onClose() {}, onAdd() {} });
    setup.renderer.root.add(view.box);
    const directory = mkdtempSync(join(tmpdir(), "vera-btw-title-"));
    const a = client("a");
    const b = client("b");
    const rt = {
        client: client("main"),
        rightPane: new TuiRightPaneState(),
        renderer: setup.renderer,
        sidebar: {
            content: { stickyScroll: false },
            setTabs(tabs: { id: string; title: string }[], selected: string) { view.update(tabs, selected, 70); },
        },
    } as unknown as TuiRuntime;
    rt.hostedSidebar = new TuiHostedSidebarAgent({
        onUpdate() {}, onFailure() {},
        onTitle: (source, title) => updateRightPaneChatTitle(rt, source, title),
    });
    try {
        rt.rightPane.openChat("a", "BTW", metadata);
        rt.rightPane.openChat("b", "BTW", metadata);
        await rt.hostedSidebar.adopt({ extensionId: metadata.owner, client: a, mention: metadata.mention, statusLabel: metadata.statusLabel, attachmentLifetime: "durable", select: false });
        await rt.hostedSidebar.adopt({ extensionId: metadata.owner, client: b, mention: metadata.mention, statusLabel: metadata.statusLabel, attachmentLifetime: "durable", select: false });
        a.emit("First side question");
        b.emit("Second side question");
        await setup.flush();
        expect(rt.rightPane.tabs.map((tab) => tab.title)).toEqual(["First side question", "Second side question"]);
        expect(setup.captureCharFrame()).toContain("First sid…");
        expect(setup.captureCharFrame()).toContain("Second si…");
        a.emit("Crow's renamed chat");
        await setup.flush();
        expect(rt.rightPane.tabs.map((tab) => tab.title)).toEqual(["Crow's renamed chat", "Second side question"]);
        expect(setup.captureCharFrame()).toContain("Crow's re…");
        expect(setup.captureCharFrame()).toContain("Second si…");
        saveTuiRightPaneLayout("main", snapshotTuiRightPane(rt.rightPane), directory);
        const restored = new TuiRightPaneState();
        restoreTuiRightPaneState(restored, loadTuiRightPaneLayout("main", directory)!);
        rt.rightPane = restored;
        a.emit("Crow's renamed chat");
        b.emit("Second side question");
        await setup.flush();
        expect(rt.rightPane.tabs.map((tab) => tab.title)).toEqual(["Crow's renamed chat", "Second side question"]);
        expect(setup.captureCharFrame()).toContain("Crow's re…");
        expect(setup.captureCharFrame()).toContain("Second si…");
    } finally {
        for (const attachment of rt.hostedSidebar.attachments) attachment.pane.close();
        setup.renderer.destroy();
        rmSync(directory, { recursive: true, force: true });
    }
});

test("cancel is the default and confirming a nonselected tab closes only that id", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-btw-close-"));
    const a = client("a");
    const b = client("b");
    const requested: string[] = [];
    const rt = {
        client: client("main"), clientGeneration: 0, rightPaneDirectory: directory,
        pendingExtensionSettings: new Map(), requestedModelChanges: new Map(),
        rightPane: new TuiRightPaneState(),
        hostedPanePersistence: { forgetPair() {} },
        dependencies: { async trashSession(id: string, force?: boolean) { requested.push(`${id} ${force}`); return { status: "trashed" } as const; } },
        sidebar: { content: {}, isShown: () => false, setTabs() {} },
        renderer: { requestRender() {} },
    } as unknown as TuiRuntime;
    rt.hostedSidebar = new TuiHostedSidebarAgent({ onUpdate() {}, onFailure() {} });
    try {
        const target = rt.rightPane.openChat("a", "First side question", metadata);
        rt.rightPane.openChat("b", "Second side question", metadata);
        await rt.hostedSidebar.adopt({ extensionId: metadata.owner, client: a, mention: metadata.mention, statusLabel: metadata.statusLabel, attachmentLifetime: "durable", select: false });
        await rt.hostedSidebar.adopt({ extensionId: metadata.owner, client: b, mention: metadata.mention, statusLabel: metadata.statusLabel, attachmentLifetime: "durable", select: false });
        const cancel = async (_rt: unknown, request: any) => {
            expect(request.title).toBe("End this BTW chat?");
            expect(request.subtitle).toContain("First side question");
            expect(request.selectedId).toBe("cancel");
            return { outcome: "cancelled" } as const;
        };
        await confirmAndCloseBtw(rt, target, cancel as never);
        expect(requested).toEqual([]);
        expect(rt.rightPane.selectedId).toBe("chat:b");
        await confirmAndCloseBtw(rt, target, (async () => ({ outcome: "selected", rowId: "end", actionId: "select" })) as never);
        expect(requested).toEqual(["a true"]);
        expect(rt.rightPane.tabs.map((tab) => tab.id)).toEqual(["chat:b"]);
        expect(rt.rightPane.selectedId).toBe("chat:b");
        expect(rt.hostedSidebar.attachments.map((item) => item.pane.agentId)).toEqual(["b"]);
    } finally {
        for (const attachment of rt.hostedSidebar.attachments) attachment.pane.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core restoring drops a side chat whose session was deleted", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-btw-restore-"));
    const rt = {
        client: client("main"), clientGeneration: 0, rightPaneDirectory: directory,
        rightPane: new TuiRightPaneState(),
        hostedPanePersistence: { forgetPair() {}, loadLegacy: () => undefined },
        dependencies: { async attachAgent() { throw new AgentAttachError("gone", "not_found"); } },
        sidebar: { content: {}, isShown: () => false, setTabs() {}, setComposer() {}, clear() {}, close() {}, setDocumentFocused() {}, isFocused: () => false, setFocused() {}, open() {}, append() {} },
        composer: { focus() {} },
        sidebarEntryNodes: [], sidebarEntryNodeIds: [], state: {},
        renderer: { requestRender() {} },
    } as unknown as TuiRuntime;
    rt.hostedSidebar = new TuiHostedSidebarAgent({ onUpdate() {}, onFailure() {} });
    try {
        const saved = new TuiRightPaneState();
        saved.openChat("gone", "BTW", metadata);
        saveTuiRightPaneLayout("main", snapshotTuiRightPane(saved), directory);
        await restoreRightPane(rt);
        expect(rt.rightPane.tabs).toEqual([]);
        expect(loadTuiRightPaneLayout("main", directory)?.tabs ?? []).toEqual([]);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
