import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { RouterProvider, useRouter } from "../../clients/ui/src/pages/router.tsx";
import { currentToasts } from "../../clients/ui/src/overlays/toasts.ts";
import type { BackgroundTaskRequest } from "../../clients/ui/src/protocol/backgroundTaskFacts.ts";
import { BackgroundTasks } from "../../clients/ui/src/session/BackgroundTasks.tsx";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";

test("background task controls read, copy, navigate, stop, clear and page", async () => {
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
    let copied = "";
    let failCopy = false;
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: {
        writeText: async (text: string) => { if (failCopy) throw new Error("denied"); copied = text; },
    } });
    const calls: BackgroundTaskRequest[] = [];
    let stopped = false;
    const running = { sessionId: "chat-session", processId: "p-crow", command: "echo crow", pid: 42, startedAt: 1, workspace: "/deck/chat", chat: true as const };
    const finished = { sessionId: "old-session", processId: "p-old", command: "echo old", pid: 43, startedAt: 1, finishedAt: 2, exitCode: 0, workspace: "/deck" };
    const later = { sessionId: "later-session", processId: "p-later", command: "echo later", pid: 44, startedAt: 1, workspace: "/deck" };
    const output = { processId: "p-crow", command: "echo crow", pid: 42, status: "running" as const, elapsedMs: 20, output: "Crow output\n" };
    const request = async (input: BackgroundTaskRequest) => {
        calls.push(input);
        if (input.action === "read") return { result: output };
        if (input.action === "stop") { stopped = true; return { result: { ...output, status: "exited" as const, exitCode: 0 } }; }
        const cursor = { sessionId: finished.sessionId, processId: finished.processId };
        return { result: {
            commands: input.limit === 0 ? [] : input.after === undefined ? [stopped ? { ...running, finishedAt: Date.now(), exitCode: 0 } : running, finished] : [later],
            runningCount: stopped ? 1 : 2, hasMore: input.limit !== 0 && input.after === undefined,
            ...(input.limit !== 0 && input.after === undefined ? { nextCursor: cursor } : {}), unavailable: 0,
        } };
    };
    const environment = { connection: { phase: "attached", sessionRows: [] }, backgroundCommands: request } as unknown as ViewEnvironment;
    let route: ReturnType<typeof useRouter>["route"] | undefined;
    function ObserveRoute() { route = useRouter().route; return null; }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const click = async (label: string) => {
        const button = Array.from(window.document.querySelectorAll("button")).find((item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label || item.querySelector("code")?.textContent === label);
        if (!button) throw new Error(`Missing button ${label}`);
        await act(async () => { button.click(); });
    };
    try {
        await act(async () => root.render(<ViewEnvContext.Provider value={environment}>
            <RouterProvider commands={new CommandRegistry()} layoutDispatch={() => {}}>
                <ObserveRoute /><BackgroundTasks />
            </RouterProvider>
        </ViewEnvContext.Provider>));
        await click("2 background commands running");
        await click("echo crow");
        expect(calls).toContainEqual({ action: "read", sessionId: "chat-session", processId: "p-crow" });
        expect(window.document.querySelector(".background-task-output")?.textContent).toBe("Crow output\n");
        await click("Copy output");
        expect(copied).toBe("Crow output\n");
        expect(currentToasts().at(-1)).toMatchObject({ text: "Output copied", tone: "success" });
        failCopy = true;
        await click("Copy output");
        expect(currentToasts().at(-1)).toMatchObject({ text: "Could not copy the output", tone: "danger" });
        await click("Open session");
        expect(route).toMatchObject({ kind: "session", agentId: "chat-session", chat: true });
        await click("2 background commands running");
        await click("Next");
        expect(window.document.body.textContent).toContain("echo later");
        await click("Previous");
        await click("Stop");
        expect(calls).toContainEqual({ action: "stop", sessionId: "chat-session", processId: "p-crow" });
        expect(window.document.body.textContent).toContain("Completed");
        await click("Clear finished");
        expect(window.document.body.textContent).not.toContain("echo old");
        expect(window.document.body.textContent).not.toContain("echo crow");
        expect((await request({ action: "read", sessionId: "chat-session", processId: "p-crow" })).result).toMatchObject({ output: "Crow output\n" });
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
