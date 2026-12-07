import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import type { SessionOverviewState, SessionWatch } from "../../clients/ui/src/session/model.ts";
import { HOST_CAPABILITY_AGENT_OVERVIEW } from "../../clients/ui/src/session/model.ts";
import { SessionOverviewButton } from "../../clients/ui/src/session/SessionOverview.tsx";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

interface SentRequest {
    readonly request_id: string;
    readonly source_offset: number;
    readonly source_limit: number;
    readonly edit_limit: number;
}

function requestOf(line: string): SentRequest {
    return JSON.parse(line) as SentRequest;
}

test("overview shows the partial marker for edited paths and re-reads page zero when the total moves", async () => {
    const window = new Window();
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        Node: window.Node,
        Event: window.Event,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const sent: string[] = [];
    let watch: SessionWatch = { ...initialWatch("session"), capabilities: [HOST_CAPABILITY_AGENT_OVERVIEW] };
    const bridge = {
        gitRead: async () => ({ kind: "state", ok: true, state: {
            folder: "/repo", repo: false, root: null, branch: null, detached: false, head: null,
            hasCommits: false, branches: [], branchesPartial: false, upstream: null, defaultDestination: null,
        } }),
    } as unknown as DesktopBridge;
    const session = (): ActiveSession => ({
        bridge,
        agentId: "session",
        contentId: "session",
        pane: "main",
        title: "Session",
        folder: "/repo",
        chat: false,
        watch,
        send: (line) => sent.push(line),
        start: () => {},
        attachEnabled: true,
    });
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    const layout = resolveLayout(defaultLayout(), contributions.snapshot());
    const workbench = { dispatch: () => {}, layout } as unknown as WorkbenchApi;
    const environment = {
        connection: { sessionRows: [] },
        log: {},
        refreshSessions: () => {},
        showMoreSessions: () => {},
        listAgents: async () => ({ agents: [] }),
        getWorkRows: async () => ({ sessions: {} }),
    } as unknown as ViewEnvironment;
    const render = async () => {
        await act(async () => root.render(
            <WorkbenchContext.Provider value={workbench}>
                <ViewEnvContext.Provider value={environment}>
                    <SessionOverviewButton session={session()} />
                </ViewEnvContext.Provider>
            </WorkbenchContext.Provider>,
        ));
    };
    const click = async (element: Element | null) => {
        if (element === null) throw new Error("Expected a control");
        await act(async () => { (element as unknown as HTMLElement).click(); });
    };
    const answer = async (patch: Partial<SessionOverviewState>) => {
        const request = requestOf(sent[sent.length - 1] ?? "{}");
        watch = {
            ...watch,
            overview: {
                requestId: request.request_id,
                sources: [],
                sourceTotal: 0,
                editedPaths: [],
                editedPathTotal: 0,
                failed: false,
                ...patch,
            },
        };
        await render();
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    };
    const section = (title: string): Element | undefined =>
        [...container.querySelectorAll(".overview-section")].find((element) =>
            element.querySelector(".overview-heading")?.textContent === title);
    const images = (count: number, total: number) => ({
        sources: Array.from({ length: count }, (_, index) => ({ id: `image-${index}` })),
        sourceTotal: total,
    });
    try {
        await render();
        await click(container.querySelector('button[aria-label="Session overview"]'));
        expect(sent).toHaveLength(1);
        expect(requestOf(sent[0] ?? "{}")).toMatchObject({ source_offset: 0, source_limit: 8, edit_limit: 1_000 });

        await answer({ ...images(8, 17), editedPaths: ["src/a.ts"], editedPathTotal: 4 });
        // Four edited paths were found but only one was read, so Changes offers the partial marker.
        expect(section("Changes")?.querySelector(".overview-view-all")?.textContent).toContain("View all");

        await click(section("Sources")?.querySelector(".overview-view-all") ?? null);
        await click(container.querySelector('button[aria-label="Next sources"]'));
        expect(requestOf(sent[sent.length - 1] ?? "{}")).toMatchObject({ source_offset: 8, source_limit: 8, edit_limit: 0 });
        await answer(images(8, 17));
        await click(container.querySelector('button[aria-label="Next sources"]'));
        expect(requestOf(sent[sent.length - 1] ?? "{}")).toMatchObject({ source_offset: 16, source_limit: 8, edit_limit: 0 });

        // A new source arrived since the cached pages were read; they are dropped and page zero is read again.
        await answer(images(1, 18));
        expect(requestOf(sent[sent.length - 1] ?? "{}")).toMatchObject({ source_offset: 0, source_limit: 8, edit_limit: 0 });
        expect(container.querySelector(".overview-meta")?.textContent).toContain("1 / 3");
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
