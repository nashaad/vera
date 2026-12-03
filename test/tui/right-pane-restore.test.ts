import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { IdentifiedTuiAgentClient } from "../../clients/tui/agent-client.ts";
import { TuiHostedSidebarAgent } from "../../clients/tui/hosted-sidebar-agent.ts";
import { TuiHostedPanePersistence } from "../../clients/tui/hosted-pane-persistence.ts";
import { closeRightPaneTab, restoreRightPane, retryRightPaneTab, selectRightPaneTab } from "../../clients/tui/main/right-pane.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { loadTuiRightPaneLayout, saveTuiRightPaneLayout, type TuiPersistedRightPaneLayout } from "../../clients/tui/right-pane-persistence.ts";
import { TuiRightPaneState } from "../../clients/tui/right-pane-state.ts";

function fakeClient(agentId: string) {
    const calls = { detach: 0, close: 0, send: 0, receive: 0 };
    const client = {
        agentId,
        viewOnly: true,
        async send() { calls.send++; },
        receive() { calls.receive++; return new Promise<never>(() => {}); },
        async detach() { calls.detach++; },
        close() { calls.close++; },
    } satisfies IdentifiedTuiAgentClient;
    return { client, calls };
}

function fixture(directory: string, attachAgent: (id: string) => Promise<IdentifiedTuiAgentClient>) {
    const notices: string[] = [];
    let focused = false;
    let shown = false;
    const hostedSidebar = new TuiHostedSidebarAgent({ onUpdate() {}, onFailure() {} });
    const rt = {
        client: fakeClient("main").client,
        clientGeneration: 0,
        composeSurfaceGeneration: 0,
        rightPaneDirectory: directory,
        rightPane: new TuiRightPaneState(),
        hostedSidebar,
        hostedPanePersistence: { loadLegacy: () => undefined, remember() {}, forgetPair() {} },
        dependencies: { attachAgent },
        state: {},
        renderer: { requestRender() {} },
        sidebarEntryNodes: [],
        sidebarEntryNodeKinds: [],
        sidebar: {
            content: { scrollTop: 0, scrollTo() {} },
            setTabs() {}, clear() {}, setDocumentFocused() {},
            isShown: () => shown,
            isFocused: () => focused,
            setFocused(value: boolean) { focused = value; },
            open() { shown = true; },
            close() { shown = false; },
            append(_label: string, text: string) { notices.push(text); },
        },
        composer: { focus() {} },
    } as unknown as TuiRuntime;
    return { rt, hostedSidebar, notices };
}

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
    const directory = mkdtempSync(join(tmpdir(), "vera-pane-restore-"));
    try { await run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

function layout(directory: string): TuiPersistedRightPaneLayout {
    const path = join(directory, "missing.md");
    return {
        tabs: [
            { kind: "chat", agentId: "crow", owner: "captain", mention: "@crow", statusLabel: "sailing" },
            { kind: "document", path },
            { kind: "chat", agentId: "raven", owner: "captain" },
        ],
        selectedId: `document:${path}`,
    };
}

async function waitFor(predicate: () => boolean): Promise<void> {
    for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await Promise.resolve();
    }
    throw new Error("Expected asynchronous restoration to finish");
}

test("@core restores ordered chat and document tabs from the real store", async () => {
    await withDirectory(async (directory) => {
        const saved = layout(directory);
        saveTuiRightPaneLayout("main", saved, directory);
        const crow = fakeClient("crow");
        const raven = fakeClient("raven");
        const requested: string[] = [];
        const { rt, hostedSidebar } = fixture(directory, async (id) => {
            requested.push(id);
            return id === "crow" ? crow.client : raven.client;
        });
        await restoreRightPane(rt);
        expect(requested).toEqual(["crow", "raven"]);
        expect(rt.rightPane.tabs.map((tab) => tab.id)).toEqual(["chat:crow", saved.selectedId!, "chat:raven"]);
        expect(rt.rightPane.selectedId).toBe(saved.selectedId);
        expect(hostedSidebar.attachments.map((item) => item.pane.client)).toEqual([crow.client, raven.client]);
        expect(hostedSidebar.pane).toBeUndefined();
        expect(loadTuiRightPaneLayout("main", directory)).toEqual(saved);
    });
});

test("@core failed attachment keeps the saved tab and retry attaches it", async () => {
    await withDirectory(async (directory) => {
        const saved = layout(directory);
        const single: TuiPersistedRightPaneLayout = { tabs: saved.tabs.slice(0, 2), selectedId: "chat:crow" };
        saveTuiRightPaneLayout("main", single, directory);
        const crow = fakeClient("crow");
        let attempts = 0;
        const { rt, hostedSidebar, notices } = fixture(directory, async () => {
            if (++attempts === 1) throw new Error("crow unavailable");
            return crow.client;
        });
        await restoreRightPane(rt);
        expect(rt.rightPane.selected?.kind === "chat" && rt.rightPane.selected.unavailable).toBe("crow unavailable");
        expect(notices.some((notice) => notice.includes("crow unavailable"))).toBe(true);
        expect(loadTuiRightPaneLayout("main", directory)).toEqual(single);
        retryRightPaneTab(rt);
        selectRightPaneTab(rt, saved.selectedId!);
        await waitFor(() => hostedSidebar.attachments.length === 1);
        expect(attempts).toBe(2);
        expect(hostedSidebar.attachments[0]?.pane.client).toBe(crow.client);
        expect(rt.rightPane.selectedId).toBe(saved.selectedId);
        expect(loadTuiRightPaneLayout("main", directory)).toEqual({ ...single, selectedId: saved.selectedId });
    });
});

test("@core an expired temporary chat remains as an unavailable tab", async () => {
    await withDirectory(async (directory) => {
        const saved: TuiPersistedRightPaneLayout = {
            tabs: [{ kind: "chat", agentId: "temporary", owner: "captain", attachmentLifetime: "ephemeral" }],
            selectedId: "chat:temporary",
        };
        saveTuiRightPaneLayout("main", saved, directory);
        const { rt, notices } = fixture(directory, async () => { throw new Error("The conversation expired"); });
        await restoreRightPane(rt);
        expect(rt.rightPane.selected).toMatchObject({
            kind: "chat", agentId: "temporary", attachmentLifetime: "ephemeral", unavailable: "The conversation expired",
        });
        expect(notices.some((notice) => notice.includes("The conversation expired"))).toBe(true);
        expect(loadTuiRightPaneLayout("main", directory)).toEqual(saved);
    });
});

test("@core closing an unavailable chat clears only its legacy pair", async () => {
    await withDirectory(async (directory) => {
        let legacy = { mainAgentId: "main", sidebarAgentId: "crow", owner: "captain" } as { mainAgentId: string; sidebarAgentId: string; owner: string } | undefined;
        let groups: readonly (readonly [string, string])[] = [["main", "crow"], ["other", "raven"]];
        const { rt } = fixture(directory, async () => { throw new Error("unavailable"); });
        rt.hostedPanePersistence = new TuiHostedPanePersistence({
            groups,
            loadPane: () => legacy,
            savePane: (_id, pane) => { legacy = pane; },
            saveGroups: (value) => { groups = value; },
        });
        rt.rightPane.openChat("crow", "crow", { owner: "captain", attachmentLifetime: "durable" });
        rt.rightPane.openDocument(join(directory, "missing.md"));
        closeRightPaneTab(rt, "chat:crow");
        expect(legacy).toBeUndefined();
        expect(groups).toEqual([["other", "raven"]]);
        expect(loadTuiRightPaneLayout("main", directory)?.tabs.map((tab) => tab.kind)).toEqual(["document"]);
    });
});

for (const departure of ["close", "switch"] as const) {
    test(`@core late attachment after ${departure} cannot replace or detach a new client`, async () => {
        await withDirectory(async (directory) => {
            const saved = layout(directory);
            const single: TuiPersistedRightPaneLayout = { tabs: saved.tabs.slice(0, 2), selectedId: saved.selectedId };
            saveTuiRightPaneLayout("main", single, directory);
            const pending = Promise.withResolvers<IdentifiedTuiAgentClient>();
            const old = fakeClient("crow");
            const newer = fakeClient("crow");
            const { rt, hostedSidebar } = fixture(directory, () => pending.promise);
            const restoring = restoreRightPane(rt);
            if (departure === "close") {
                closeRightPaneTab(rt, "chat:crow");
            } else {
                rt.client = fakeClient("other-main").client;
                rt.clientGeneration++;
                rt.rightPane.clear();
                rt.rightPane.openDocument(join(directory, "other-missing.md"));
            }
            await hostedSidebar.adopt({ extensionId: "captain", client: newer.client, select: false });
            const selected = rt.rightPane.selectedId;
            pending.resolve(old.client);
            await restoring;
            expect(rt.rightPane.selectedId).toBe(selected);
            expect(hostedSidebar.attachments.map((item) => item.pane.client)).toEqual([newer.client]);
            expect(old.calls.detach).toBe(1);
            expect(old.calls.close).toBe(0);
            expect(newer.calls.detach).toBe(0);
            expect(newer.calls.close).toBe(0);
            expect(loadTuiRightPaneLayout("main", directory)).toEqual(departure === "close"
                ? { tabs: [saved.tabs[1]!], selectedId: saved.selectedId }
                : single);
        });
    });
}
