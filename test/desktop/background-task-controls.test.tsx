import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useRef, useState, type ReactNode } from "react";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { registerSessionCommands, SESSION_COMMANDS } from "../../clients/ui/src/commands/session-commands.ts";
import { currentToasts } from "../../clients/ui/src/overlays/toasts.ts";
import { RouterProvider, useRouter } from "../../clients/ui/src/pages/router.tsx";
import type { BackgroundTaskRequest, BackgroundTaskResponse, BackgroundTaskRow } from "../../clients/ui/src/protocol/backgroundTaskFacts.ts";
import { BackgroundTasks } from "../../clients/ui/src/session/BackgroundTasks.tsx";
import { closeBackgroundTasks } from "../../clients/ui/src/session/backgroundTasksPanel.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction } from "../../clients/ui/src/workbench/state.ts";

test("background task panel reads, copies, navigates, stops, clears and loads more", async () => {
    const calls: BackgroundTaskRequest[] = [];
    const startedAt = Date.now() - 90_000;
    const running: BackgroundTaskRow = { sessionId: "chat-session", processId: "p-crow", command: "bun test crow", pid: 42, startedAt, workspace: "/deck/chat", chat: true };
    const finished: BackgroundTaskRow = { sessionId: "old-session", processId: "p-old", command: "echo old", pid: 43, startedAt: 1_000, finishedAt: 3_000, exitCode: 0, workspace: "/deck" };
    const failed: BackgroundTaskRow = { sessionId: "old-session", processId: "p-sunk", command: "echo sunk", pid: 45, startedAt: 1_000, finishedAt: 2_000, exitCode: 2, workspace: "/deck" };
    const later: BackgroundTaskRow = { sessionId: "later-session", processId: "p-later", command: "echo later", pid: 44, startedAt: startedAt + 1_000, workspace: "/deck" };
    const output = { processId: "p-crow", command: "bun test crow", pid: 42, status: "running" as const, elapsedMs: 20, output: "Crow output\n" };
    let stoppedAt: number | undefined;
    const request = async (input: BackgroundTaskRequest): Promise<BackgroundTaskResponse> => {
        calls.push(input);
        if (input.action === "read") return { result: output };
        if (input.action === "stop") {
            stoppedAt = Date.now();
            return { result: { ...output, status: "exited", exitCode: 137 } };
        }
        const first = stoppedAt === undefined ? running : { ...running, finishedAt: stoppedAt, exitCode: 137, stopped: true as const };
        const more = input.limit !== 0 && input.after === undefined;
        return { result: {
            commands: input.limit === 0 ? [] : input.after === undefined ? [first, finished, failed] : [later],
            runningCount: stoppedAt === undefined ? 2 : 1,
            oldestRunningStartedAt: stoppedAt === undefined ? startedAt : later.startedAt,
            hasMore: more,
            ...(more ? { nextCursor: { sessionId: failed.sessionId, processId: failed.processId } } : {}),
            unavailable: 0,
        } };
    };
    let copied = "";
    let failCopy = false;
    await withPanel(request, async ({ window, click, route }) => {
        Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: {
            writeText: async (text: string) => { if (failCopy) throw new Error("denied"); copied = text; },
        } });
        const panel = () => window.document.querySelector(".background-tasks-sheet");
        const card = (command: string) => Array.from(window.document.querySelectorAll(".background-task"))
            .find((item) => item.querySelector("code")?.textContent === command);
        expect(window.document.querySelector(".background-tasks-age")?.textContent).toBe("1m 30s");
        await click("2 background tasks running");
        expect(card("bun test crow")?.querySelector(".background-task-meta")?.textContent).toStartWith("Test1m 30s");
        expect(card("echo old")?.querySelector(".background-task-meta")?.textContent).toBe("ShellCompleted2s");
        expect(card("echo sunk")?.querySelector(".background-task-meta")?.textContent).toBe("ShellFailed1sexit 2");

        await click("bun test crow");
        expect(calls).toContainEqual({ action: "read", sessionId: "chat-session", processId: "p-crow" });
        expect(window.document.querySelector(".background-task-output")?.textContent).toBe("Crow output\n");
        await click("Copy output");
        expect(copied).toBe("Crow output\n");
        expect(currentToasts().at(-1)).toMatchObject({ text: "Output copied", tone: "success" });
        failCopy = true;
        await click("Copy output");
        expect(currentToasts().at(-1)).toMatchObject({ text: "Could not copy the output", tone: "danger" });
        await click("Open its session");
        expect(route()).toMatchObject({ kind: "session", agentId: "chat-session", chat: true });
        expect(panel()).toBeNull();

        await click("2 background tasks running");
        await click("Load more");
        expect(calls).toContainEqual({ action: "list", limit: 50, after: { sessionId: "old-session", processId: "p-sunk" } });
        expect(card("echo later")).toBeDefined();
        expect(card("bun test crow")).toBeDefined();

        await click("Stop this task");
        expect(calls).toContainEqual({ action: "stop", sessionId: "chat-session", processId: "p-crow" });
        expect(currentToasts().at(-1)).toMatchObject({ text: "Stopped bun test crow", tone: "success" });
        expect(card("bun test crow")?.getAttribute("data-state")).toBe("stopped");
        expect(card("bun test crow")?.querySelector(".background-task-meta")?.textContent).not.toContain("exit");

        await click("Clear finished");
        expect(card("echo old")).toBeUndefined();
        expect(card("echo sunk")).toBeUndefined();
        expect(card("bun test crow")).toBeUndefined();
        expect(card("echo later")).toBeDefined();
    });
});

test("background task command opens the panel while the indicator is hidden", async () => {
    const request = async (): Promise<BackgroundTaskResponse> => ({ result: { commands: [], runningCount: 0, hasMore: false, unavailable: 0 } });
    await withPanel(request, async ({ window, commands }) => {
        expect(window.document.querySelector(".background-tasks-pill")).toBeNull();
        const dispose = registerSessionCommands(commands);
        try {
            await act(async () => { commands.execute(SESSION_COMMANDS.tasks); });
            const panel = window.document.querySelector(".background-tasks-sheet");
            expect(panel?.textContent).toContain("Nothing is running.");
            expect(panel?.textContent).toContain("Nothing has finished yet.");
        } finally {
            dispose();
        }
    });
});

interface PanelControls {
    readonly window: Window;
    readonly commands: CommandRegistry;
    readonly click: (label: string) => Promise<void>;
    readonly route: () => ReturnType<typeof useRouter>["route"] | undefined;
}

async function withPanel(
    backgroundCommands: (input: BackgroundTaskRequest) => Promise<BackgroundTaskResponse>,
    run: (controls: PanelControls) => Promise<void>,
): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, Event: window.Event, MouseEvent: window.MouseEvent,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const environment = { connection: { phase: "attached", sessionRows: [] }, backgroundCommands } as unknown as ViewEnvironment;
    const commands = new CommandRegistry();
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    function TestRouter({ children }: { readonly children: ReactNode }) {
        const [state, setState] = useState(initialWorkbenchState);
        const current = useRef(state);
        const propose = (action: WorkbenchAction) => reduceWorkbench(current.current, action, contributions.snapshot());
        const dispatch = (action: WorkbenchAction) => { current.current = propose(action); setState(current.current); };
        return <RouterProvider commands={commands}
            loaded workbench={state} restoredSessionId={undefined} dispatchWorkbench={dispatch}
            getWorkbench={() => current.current} proposeWorkbench={propose}>{children}</RouterProvider>;
    }
    let route: ReturnType<typeof useRouter>["route"] | undefined;
    function ObserveRoute(): ReactNode { route = useRouter().route; return null; }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const click = async (label: string) => {
        const button = Array.from(window.document.querySelectorAll("button")).find((item) => item.textContent?.trim() === label
            || item.getAttribute("aria-label") === label || item.querySelector("code")?.textContent === label);
        if (!button) throw new Error(`Missing button ${label}`);
        await act(async () => { button.click(); });
    };
    try {
        await act(async () => root.render(<ViewEnvContext.Provider value={environment}>
            <TestRouter>
                <ObserveRoute /><BackgroundTasks />
            </TestRouter>
        </ViewEnvContext.Provider>));
        await run({ window, commands, click, route: () => route });
    } finally {
        await act(async () => {
            closeBackgroundTasks();
            root.unmount();
        });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}
