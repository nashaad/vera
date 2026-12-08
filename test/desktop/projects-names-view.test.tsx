import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";

import type { WorkRowFacts } from "../../clients/ui/src/protocol/client.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { useProjectNames, type ProjectNamesInput } from "../../clients/ui/src/projects/names.ts";
import type { WorkDetails } from "../../clients/ui/src/state/useWorkDetails.ts";

function facts(name: string): WorkRowFacts {
    return { name, workspace: "/tmp/work", status: "idle", live: true, chat: false };
}

function project(index: number, threads: number): ProjectSummary {
    const sessions = [{ id: `coordinator-${index}`, role: "coordinator" as const }];
    for (let thread = 0; thread < threads; thread += 1) {
        sessions.push({ id: `thread-${index}-${thread}`, role: "thread" as const });
    }
    return {
        id: `project-${index}`,
        title: `Project ${index}`,
        created_at: 1,
        updated_at: 1,
        session_count: sessions.length,
        coordinator_count: 1,
        sessions,
    };
}

interface Controls {
    setProjects(projects: readonly ProjectSummary[]): void;
    setExpanded(expanded: ReadonlySet<string>): void;
    setLoaded(loaded: ReadonlyMap<string, unknown>): void;
    setThreadLimits(limits: ReadonlyMap<string, number>): void;
}

let controls: Controls | undefined;
let latest: WorkDetails = {};

async function flush(ms = 20): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

const mounted: Window[] = [];

afterEach(async () => {
    controls = undefined;
    latest = {};
    while (mounted.length > 0) await mounted.pop()!.happyDOM.close();
});

async function mount(projects: readonly ProjectSummary[], expanded: readonly string[], request: ProjectNamesInput["request"]) {
    const window = new Window({ url: "https://example.test/" });
    mounted.push(window);
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        Node: window.Node,
        Element: window.Element,
        HTMLElement: window.HTMLElement,
        Event: window.Event,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    function WithRequest() {
        const [projectsState, setProjects] = useState(projects);
        const [expandedState, setExpanded] = useState<ReadonlySet<string>>(new Set(expanded));
        const [loaded, setLoaded] = useState<ReadonlyMap<string, unknown>>(new Map());
        const [threadLimits, setThreadLimits] = useState<ReadonlyMap<string, number>>(new Map());
        controls = { setProjects, setExpanded, setLoaded, setThreadLimits };
        const input: ProjectNamesInput = {
            projects: projectsState,
            expanded: expandedState,
            threadLimits,
            loaded,
            attached: true,
            request,
        };
        latest = useProjectNames(input);
        return null;
    }
    await act(async () => {
        root.render(<WithRequest />);
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
    return async () => {
        await act(async () => root.unmount());
        for (const [key, descriptor] of previous) {
            if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    };
}

test("five expanded projects keep all 130 names across rows changes", async () => {
    const projects = [1, 2, 3, 4, 5].map((index) => project(index, 25));
    const calls: string[][] = [];
    const request = async (ids: readonly string[]) => {
        calls.push([...ids]);
        return { sessions: Object.fromEntries(ids.map((id) => [id, facts(`N ${id}`)])) };
    };
    const unmount = await mount(projects, projects.map((item) => item.id), request);
    await flush(50);

    expect(Object.keys(latest)).toHaveLength(130);
    const initialCalls = calls.length;
    for (let change = 0; change < 3; change += 1) {
        await act(async () => {
            controls!.setLoaded(new Map([["recent", change]]));
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
    }
    expect(calls).toHaveLength(initialCalls);
    expect(Object.keys(latest)).toHaveLength(130);
    await unmount();
});

test("unresolved ids retry only on collapse and expand or a list change", async () => {
    const item = project(1, 1);
    const calls: string[][] = [];
    const request = async (ids: readonly string[]) => {
        calls.push([...ids]);
        return { sessions: { "coordinator-1": facts("Captain") } };
    };
    const unmount = await mount([item], [item.id], request);
    await flush(50);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("thread-1-0");

    for (let change = 0; change < 3; change += 1) {
        await act(async () => {
            controls!.setLoaded(new Map([["recent", change]]));
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
    }
    expect(calls).toHaveLength(1);

    await act(async () => {
        controls!.setExpanded(new Set());
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
        controls!.setExpanded(new Set([item.id]));
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(calls).toHaveLength(2);

    await act(async () => {
        controls!.setProjects([{ ...item }]);
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(calls).toHaveLength(3);
    await unmount();
});

test("a late name result for an id that left the screen is not cached", async () => {
    const item = project(1, 1);
    let resolveRows: ((value: { sessions: Record<string, WorkRowFacts> }) => void) | undefined;
    const request = (_ids: readonly string[]) => new Promise<{ sessions: Record<string, WorkRowFacts> }>((resolve) => {
        resolveRows = resolve;
    });
    const unmount = await mount([item], [item.id], request);
    await flush(20);
    expect(typeof resolveRows).toBe("function");

    await act(async () => {
        controls!.setLoaded(new Map([["thread-1-0", {}]]));
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
        resolveRows!({
            sessions: {
                "coordinator-1": facts("Captain"),
                "thread-1-0": facts("Late thread"),
            },
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(latest["coordinator-1"]?.name).toBe("Captain");
    expect(latest["thread-1-0"]).toBeUndefined();
    await unmount();
});

test("a visible set larger than 1,000 names is not evicted", async () => {
    const projects = Array.from({ length: 11 }, (_, index) => project(index + 1, 100));
    const request = async (ids: readonly string[]) => ({
        sessions: Object.fromEntries(ids.map((id) => [id, facts(`N ${id}`)])),
    });
    const unmount = await mount(projects, projects.map((item) => item.id), request);
    await act(async () => {
        controls!.setThreadLimits(new Map(projects.map((item) => [item.id, 100])));
        await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(Object.keys(latest)).toHaveLength(1_111);
    await unmount();
});
