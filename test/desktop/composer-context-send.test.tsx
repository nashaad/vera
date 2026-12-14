import { expect, test } from "bun:test";
import { act } from "react";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { NewChatComposer } from "../../clients/ui/src/composer/NewChatComposer.tsx";
import { enqueuePaneContext, enqueuePaneDraft, takePaneOffer } from "../../clients/ui/src/composer/pane-context.ts";
import { SessionComposer } from "../../clients/ui/src/composer/SessionComposer.tsx";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { NO_AGENT_START } from "../../clients/ui/src/session/agentGate.ts";
import { MESSAGE_ALL_TEXT_ONLY } from "../../clients/ui/src/session/messageAll.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { initialWorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { installDOM } from "../dom.ts";

interface ComposerFixture {
    readonly container: HTMLElement;
    readonly target: string;
    readonly lines: string[];
    readonly broadcasts: { readonly ids: readonly string[]; readonly text: string }[];
    readonly render: () => Promise<void>;
    readonly cleanup: () => Promise<void>;
}

interface FixtureOptions {
    readonly kind: "session" | "new";
    readonly target: string;
}

async function composerFixture({ kind, target }: FixtureOptions): Promise<ComposerFixture> {
    const restoreDOM = installDOM();
    const previousActEnvironment = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    const previousResizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    Object.defineProperty(globalThis, "ResizeObserver", {
        configurable: true,
        writable: true,
        value: class { observe() {} unobserve() {} disconnect() {} },
    });
    const lines: string[] = [];
    const broadcasts: { readonly ids: readonly string[]; readonly text: string }[] = [];
    const bridge = {
        reportComposerDraft: () => {},
        messageSessions: async (ids: readonly string[], text: string) => {
            broadcasts.push({ ids, text });
            return { ok: true as const, results: ids.map((session_id) => ({ session_id, outcome: "queued" as const })) };
        },
        chooseImages: async () => [],
        chooseFolder: async () => undefined,
        checkComposerFile: async () => ({ kind: "file" as const }),
        prepareComposerFiles: async () => ({ paths: [] }),
        moveSession: async () => ({ status: "moved" as const }),
        readBranch: async () => undefined,
        existingFolders: async (folders: readonly string[]) => folders,
        createSession: async () => ({ ok: false as const, reason: "not used" }),
        readModelSettings: async () => ({ ok: false as const, reason: "not used" }),
        readNewSessionAgents: async () => ({ ok: false as const, reason: "not used" }),
        onEvent: () => () => {},
    } as unknown as DesktopBridge;
    const environment = {
        connection: { phase: "attached", sessionRows: [{ id: "fixture", name: "fixture", workspace: "", status: "idle", live: true, kind: "interactive", chat: true }] },
        listAgents: async () => ({ agents: [{ id: "fixture", status: "idle", kind: "interactive", live: true }] }),
    } as unknown as ViewEnvironment;
    const workbench = initialWorkbenchState(defaultLayout());
    const workbenchApi = {
        layout: resolveLayout(defaultLayout(), { containers: [], views: [] }),
        dispatch: () => {},
        run: () => {},
        hidden: new Set<string>(),
    } as unknown as WorkbenchApi;
    const container = document.createElement("div");
    document.body.append(container);
    const commands = new CommandRegistry();
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container);
    function Harness() {
        return (
            <RouterProvider commands={commands} loaded workbench={workbench} restoredSessionId={undefined}
                dispatchWorkbench={() => {}} getWorkbench={() => workbench} proposeWorkbench={() => workbench}>
                <WorkbenchContext.Provider value={workbenchApi}>
                    <ViewEnvContext.Provider value={environment}>
                        {kind === "session"
                            ? <SessionComposer mode="session" bridge={bridge} agentId={target.slice("session:".length)}
                                watch={{ ...initialWatch(target.slice("session:".length)), phase: "attached" }} send={(line) => lines.push(line)}
                                folder={undefined} chat onMoved={() => {}} onMoveRefused={() => {}} agentStart={NO_AGENT_START} />
                            : <NewChatComposer mode="new" bridge={bridge} />}
                    </ViewEnvContext.Provider>
                </WorkbenchContext.Provider>
            </RouterProvider>
        );
    }
    return {
        container,
        target,
        lines,
        broadcasts,
        async render() {
            await act(async () => { root.render(<Harness />); });
        },
        async cleanup() {
            await act(async () => root.unmount());
            container.remove();
            while (takePaneOffer(target) !== undefined) {}
            restoreDOM();
            if (previousActEnvironment) Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
            else Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
            if (previousResizeObserver) Object.defineProperty(globalThis, "ResizeObserver", previousResizeObserver);
            else Reflect.deleteProperty(globalThis, "ResizeObserver");
        },
    };
}

test("@core a normal send still appends pane context", async () => {
    const fixture = await composerFixture({ kind: "session", target: "session:composer-context-send" });
    try {
        expect(enqueuePaneDraft(fixture.target, "Please inspect.")).toBe(true);
        expect(enqueuePaneContext(fixture.target, { kind: "text", label: "Map", text: "North cove" })).toBe(true);
        await fixture.render();
        expect(fixture.container.querySelector('[aria-label="Remove Map"]')).not.toBeNull();
        const send = fixture.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
        expect(send?.disabled).toBe(false);
        await act(async () => { send!.click(); });
        expect(fixture.lines).toHaveLength(1);
        expect(JSON.parse(fixture.lines[0]!)).toMatchObject({
            type: "prompt",
            content: "Please inspect.\n\nAttached context:\n\nMap:\nNorth cove",
        });
        expect(fixture.container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("");
        expect(fixture.container.querySelector('[aria-label="Remove Map"]')).toBeNull();
    } finally {
        await fixture.cleanup();
    }
});

test("@core a session broadcast with pane context keeps the draft and chips without sending", async () => {
    const fixture = await composerFixture({ kind: "session", target: "session:composer-context-broadcast" });
    const draft = "@all  Check the map";
    try {
        expect(enqueuePaneDraft(fixture.target, draft)).toBe(true);
        expect(enqueuePaneContext(fixture.target, { kind: "text", label: "Map", text: "North cove" })).toBe(true);
        expect(enqueuePaneContext(fixture.target, { kind: "text", label: "Log", text: "Calm seas" })).toBe(true);
        await fixture.render();
        const input = fixture.container.querySelector<HTMLTextAreaElement>("textarea");
        const map = fixture.container.querySelector('[aria-label="Remove Map"]');
        const log = fixture.container.querySelector('[aria-label="Remove Log"]');
        const send = fixture.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
        expect(input?.value).toBe(draft);
        expect(map).not.toBeNull();
        expect(log).not.toBeNull();
        expect(send?.disabled).toBe(false);
        await act(async () => { send!.click(); });
        expect(fixture.container.textContent).toContain(MESSAGE_ALL_TEXT_ONLY);
        expect(input?.value).toBe(draft);
        expect(fixture.container.querySelector('[aria-label="Remove Map"]')).toBe(map);
        expect(fixture.container.querySelector('[aria-label="Remove Log"]')).toBe(log);
        expect(fixture.lines).toEqual([]);
        expect(fixture.broadcasts).toEqual([]);
    } finally {
        await fixture.cleanup();
    }
});

test("@core a New Chat broadcast with pane context keeps the draft and chips without sending", async () => {
    const fixture = await composerFixture({ kind: "new", target: "new" });
    const draft = "@all  Check the map";
    try {
        expect(enqueuePaneDraft(fixture.target, draft)).toBe(true);
        expect(enqueuePaneContext(fixture.target, { kind: "text", label: "Map", text: "North cove" })).toBe(true);
        await fixture.render();
        const input = fixture.container.querySelector<HTMLTextAreaElement>("textarea");
        const map = fixture.container.querySelector('[aria-label="Remove Map"]');
        const send = fixture.container.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
        expect(input?.value).toBe(draft);
        expect(map).not.toBeNull();
        expect(send?.disabled).toBe(false);
        await act(async () => { send!.click(); });
        expect(fixture.container.textContent).toContain(MESSAGE_ALL_TEXT_ONLY);
        expect(input?.value).toBe(draft);
        expect(fixture.container.querySelector('[aria-label="Remove Map"]')).toBe(map);
        expect(fixture.broadcasts).toEqual([]);
    } finally {
        await fixture.cleanup();
    }
});
