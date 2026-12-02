import { expect, mock, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { createTuiComposer } from "../../clients/tui/composer.ts";
import {
    closeComposerContext,
    disposeComposerContexts,
    initializeComposerContexts,
    openComposerContext,
    withComposerContext,
} from "../../clients/tui/main/composer-context.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { TuiRightPaneState } from "../../clients/tui/right-pane-state.ts";
import { createTuiState } from "../../clients/tui/state.ts";

let materialize: (path: string) => Promise<{ path: string; source: string; release: () => Promise<void> }>;
mock.module("../../clients/tui/dropped-image.ts", () => ({
    materializeDroppedImage: (path: string) => materialize(path),
}));
mock.module("../../clients/tui/main.ts", () => ({
    focusActiveSurface() {}, renderCommandSuggestions() {}, renderState() {}, renderStatus() {},
    anyOverlayOpen: () => false, showStatusNotice() {}, reportConnectionError() {},
}));
mock.module("../../clients/tui/main/agents-dials.ts", () => ({
    focusedAgentClient: (rt: TuiRuntime) => rt.sidebar.isFocused() ? rt.hostedSidebar.pane!.client : rt.client,
    focusedAgentState: (rt: TuiRuntime) => rt.sidebar.isFocused() ? rt.hostedSidebar.pane!.state.state : rt.state,
    hostOwnsPromptQueue: () => false,
    setSidebarFocused() {},
}));
mock.module("../../clients/tui/main/sidebar-pane.ts", () => ({
    hostedAgentAddressing: () => ({ primary: "vera", secondary: "peer", broadcast: "all" }),
}));
mock.module("../../clients/tui/main/chrome.ts", () => ({
    adoptFallbackSessionTitle() {}, workerFreeAction: () => false,
}));
mock.module("../../clients/tui/main/notices.ts", () => ({ interruptClearsDraft() {} }));
mock.module("../../clients/tui/main/quit-confirm.ts", () => ({ quitConfirmIsOpen: () => false }));
let resumedSubmits = 0;
mock.module("../../clients/tui/main/submit-prompt.ts", () => ({
    resumePendingImageSubmit() {}, submitPrompt() { resumedSubmits += 1; },
}));

const { attachPastedImage, capturePromptOrigin, offerMessageToExtensions, routeVisibleAgentPrompt } = await import("../../clients/tui/main/prompt-routing.ts");
const { flushDeferredQueueRecall, recallNewestQueuedPrompt, settleQueueRecall } = await import("../../clients/tui/main/queue-recall.ts");

async function fixture() {
    const setup = await createTestRenderer({ width: 100, height: 24 });
    const main = createTuiComposer(setup.renderer, () => {});
    const calls = { main: [] as unknown[], a: [] as unknown[], b: [] as unknown[] };
    const mainClient = { agentId: "main", workspace: "/work", send: async (command: unknown) => { calls.main.push(command); } };
    let sendA: (command: unknown) => Promise<void> = async () => {};
    let attachA: (requestId: string, path: string, signal: AbortSignal) => Promise<{ id: string; name: string }> = async () => ({ id: "image-a", name: "a.png" });
    const clientA = { agentId: "a", send: async (command: unknown) => { calls.a.push(command); await sendA(command); } };
    const clientB = { agentId: "b", send: async (command: unknown) => { calls.b.push(command); } };
    const paneA = { agentId: "a", client: clientA, state: { state: createTuiState() }, attachImage: (...args: [string, string, AbortSignal]) => attachA(...args) };
    const paneB = { agentId: "b", client: clientB, state: { state: createTuiState() } };
    const attachments = [{ pane: paneA, mention: "peer" }, { pane: paneB, mention: "other" }];
    const rightPane = new TuiRightPaneState();
    const tabA = rightPane.openChat("a", "a");
    const tabB = rightPane.openChat("b", "b");
    let focused = true;
    const hostedSidebar = { attachments, pane: paneA, mention: "peer" };
    const rt = {
        renderer: setup.renderer, composer: main, pendingImages: [], submitAfterImageAttachment: false,
        rightPane, hostedSidebar, client: mainClient, sidebar: { isFocused: () => focused, setFocused: (value: boolean) => { focused = value; } },
        state: createTuiState(), droppedImageReleases: new Map(), shuttingDown: false,
    } as unknown as TuiRuntime;
    initializeComposerContexts(rt, {
        onSubmit() {}, onImagePathPaste() {},
        release(requestId) { const release = rt.droppedImageReleases.get(requestId); if (release !== undefined) void release(); rt.droppedImageReleases.delete(requestId); },
        onCreate() {},
    });
    const a = openComposerContext(rt, tabA);
    const b = openComposerContext(rt, tabB);
    function selectB() {
        rightPane.select(tabB.id);
        hostedSidebar.pane = paneB as typeof paneA;
        hostedSidebar.mention = "other";
    }
    return {
        setup, rt, calls, a, b, tabA, tabB, clientA, paneA, paneB, selectB,
        setSendA(fn: typeof sendA) { sendA = fn; },
        setAttachA(fn: typeof attachA) { attachA = fn; },
        selectA() { rightPane.select(tabA.id); hostedSidebar.pane = paneA; hostedSidebar.mention = "peer"; },
        dispose() { disposeComposerContexts(rt); setup.renderer.destroy(); },
    };
}

async function ticks(): Promise<void> {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

test("capturing an overridden composer uses its client after selection changes", async () => {
    const f = await fixture();
    try {
        f.selectB();
        const origin = withComposerContext(f.rt, f.a, () => capturePromptOrigin(f.rt));
        expect(Object.is(origin.client, f.clientA)).toBe(true);
        expect(Object.is(origin.side, f.paneA)).toBe(true);
    } finally { f.dispose(); }
});

test("intercept completion clears its owner, not an identical selected draft", async () => {
    const f = await fixture();
    try {
        f.a.composer.setComposerText("same text");
        f.b.composer.setComposerText("same text");
        const pending = Promise.withResolvers<{ kind: "handled" }>();
        f.rt.clientExtensionRegistry = { interceptMessage: () => pending.promise } as never;
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        offerMessageToExtensions(f.rt, "same text", origin);
        f.selectB();
        pending.resolve({ kind: "handled" });
        await ticks();
        expect(f.a.composer.plainText).toBe("");
        expect(f.b.composer.plainText).toBe("same text");
    } finally { f.dispose(); }
});

test("an edited origin is not cleared when its text returns to the same value", async () => {
    const f = await fixture();
    try {
        f.a.composer.setComposerText("same text");
        const pending = Promise.withResolvers<{ kind: "handled" }>();
        f.rt.clientExtensionRegistry = { interceptMessage: () => pending.promise } as never;
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        offerMessageToExtensions(f.rt, "same text", origin);
        f.a.composer.setComposerText("different");
        f.a.composer.setComposerText("same text");
        pending.resolve({ kind: "handled" });
        await ticks();
        expect(f.a.composer.plainText).toBe("same text");
    } finally { f.dispose(); }
});

test("an interceptor does not resume an edited draft", async () => {
    const f = await fixture();
    try {
        resumedSubmits = 0;
        f.a.composer.setComposerText("first");
        const pending = Promise.withResolvers<{ kind: "pass" }>();
        f.rt.clientExtensionRegistry = { interceptMessage: () => pending.promise } as never;
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        offerMessageToExtensions(f.rt, "first", origin);
        f.a.composer.setComposerText("changed");
        pending.resolve({ kind: "pass" });
        await ticks();
        expect(f.a.composer.plainText).toBe("changed");
        expect(resumedSubmits).toBe(0);
        expect(f.calls.a).toEqual([]);
    } finally { f.dispose(); }
});

test("a dropped image belongs to its originating chat after a tab switch", async () => {
    const f = await fixture();
    try {
        f.rt.rightPane.select(f.tabA.id);
        const dropped = Promise.withResolvers<{ path: string; source: string; release: () => Promise<void> }>();
        const attached = Promise.withResolvers<{ id: string; name: string }>();
        let released = 0;
        materialize = () => dropped.promise;
        f.setAttachA(() => attached.promise);
        attachPastedImage(f.rt, "/source/a.png");
        f.selectB();
        dropped.resolve({ path: "/copy/a.png", source: "/source/a.png", release: async () => { released += 1; } });
        await ticks();
        attached.resolve({ id: "image-a", name: "a.png" });
        await ticks();
        expect(f.a.pendingImages).toHaveLength(1);
        expect(f.a.pendingImages[0]?.id).toBe("image-a");
        expect(f.b.pendingImages).toEqual([]);
        expect(released).toBe(1);
    } finally { f.dispose(); }
});

test("late materialization releases its file after the chat closes and reopens", async () => {
    const f = await fixture();
    try {
        f.rt.rightPane.select(f.tabA.id);
        const dropped = Promise.withResolvers<{ path: string; source: string; release: () => Promise<void> }>();
        let released = 0;
        materialize = () => dropped.promise;
        attachPastedImage(f.rt, "/source/a.png");
        closeComposerContext(f.rt, f.tabA);
        f.rt.rightPane.remove(f.tabA.id);
        const reopened = openComposerContext(f.rt, f.rt.rightPane.openChat("a", "again"));
        dropped.resolve({ path: "/copy/a.png", source: "/source/a.png", release: async () => { released += 1; } });
        await ticks();
        expect(reopened.pendingImages).toEqual([]);
        expect(released).toBe(1);
    } finally { f.dispose(); }
});

test("deferred queue recall returns to its owner without replacing another draft", async () => {
    const f = await fixture();
    try {
        f.selectA();
        f.paneA.state.state = { ...createTuiState(), queuedPrompts: [{ content: "queued text", state: "held" }] } as never;
        expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
        const sent = f.calls.a[0] as { requestId: string };
        f.a.composer.setComposerText("edit in flight");
        f.selectB();
        f.paneB.state.state = { ...createTuiState(), queuedPrompts: [{ content: "other queued text", state: "held" }] } as never;
        f.b.composer.setComposerText("another draft");
        settleQueueRecall(f.rt, { type: "prompt_withdrawn", requestId: sent.requestId, content: "queued text" } as never, f.clientA as never);
        expect(f.b.composer.plainText).toBe("another draft");
        expect(recallNewestQueuedPrompt(f.rt)).toBe(false);
        expect(f.calls.b).toEqual([]);
        f.selectA();
        flushDeferredQueueRecall(f.rt, f.clientA as never);
        expect(f.a.composer.plainText).toBe("queued text\nedit in flight");
        expect(f.b.composer.plainText).toBe("another draft");
    } finally { f.dispose(); }
});

test("a recalled prompt cannot enter a reopened chat with the same client", async () => {
    const f = await fixture();
    try {
        f.selectA();
        f.paneA.state.state = { ...createTuiState(), queuedPrompts: [{ content: "queued", state: "held" }] } as never;
        expect(recallNewestQueuedPrompt(f.rt)).toBe(true);
        const sent = f.calls.a[0] as { requestId: string };
        closeComposerContext(f.rt, f.tabA);
        f.rt.rightPane.remove(f.tabA.id);
        const tab = f.rt.rightPane.openChat("a", "again");
        const reopened = openComposerContext(f.rt, tab);
        settleQueueRecall(f.rt, { type: "prompt_withdrawn", requestId: sent.requestId, content: "queued" } as never, f.clientA as never);
        expect(reopened.composer.plainText).toBe("");
    } finally { f.dispose(); }
});

test("a deferred broadcast keeps both recipients and does not clear an edited draft", async () => {
    const f = await fixture();
    try {
        const sent = Promise.withResolvers<void>();
        f.setSendA(() => sent.promise);
        f.a.composer.setComposerText("@all hello");
        const origin = capturePromptOrigin(f.rt, f.a, f.clientA as never);
        expect(routeVisibleAgentPrompt(f.rt, "@all hello", origin)).toBe(true);
        await ticks();
        f.selectB();
        f.b.composer.setComposerText("other draft");
        f.a.composer.setComposerText("edited draft");
        sent.resolve();
        await ticks();
        expect(f.calls.a).toEqual([{ type: "prompt", content: "hello" }]);
        expect(f.calls.main).toEqual([{ type: "prompt", content: "hello" }]);
        expect(f.a.composer.plainText).toBe("edited draft");
        expect(f.b.composer.plainText).toBe("other draft");
    } finally { f.dispose(); }
});
