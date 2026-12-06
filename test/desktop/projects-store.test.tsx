import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import type { ProjectListCursor, ProjectRequestName, ProjectsResult, ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import {
    collapseProjects,
    ensurePinnedProjects,
    loadProjects,
    pinnedProjectList,
    reloadProjects,
    resetProjects,
    showMoreProjects,
    useProjects,
    type ProjectsState,
} from "../../clients/ui/src/projects/store.ts";

type Bridge = (name: ProjectRequestName, payload: Record<string, unknown>) => Promise<ProjectsResult<unknown>>;

function summary(index: number, overrides: Partial<ProjectSummary> = {}): ProjectSummary {
    return {
        id: `project-${index}`,
        title: `Project ${index}`,
        created_at: index,
        updated_at: index,
        session_count: 0,
        coordinator_count: 0,
        sessions: [],
        ...overrides,
    };
}

function page(projects: readonly ProjectSummary[], total: number, next: ProjectListCursor | null): ProjectsResult<unknown> {
    return { ok: true, value: { projects, total, next_cursor: next } };
}

function record(id: string, title: string): unknown {
    return {
        schema_version: 1,
        id,
        title,
        ask: "",
        created_at: 1,
        updated_at: 2,
        sessions: [],
        values: {},
    };
}

async function flush(ms = 0): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

interface Mounted {
    readonly window: Window;
    readonly state: () => ProjectsState;
    readonly unmount: () => Promise<void>;
}

let latest: ProjectsState | undefined;

function Probe() {
    latest = useProjects(true);
    return null;
}

async function mount(bridge: Bridge): Promise<Mounted> {
    const window = new Window({ url: "https://example.test/" });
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
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: { projects: bridge } });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    await act(async () => {
        root.render(<Probe />);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return {
        window,
        state: () => {
            if (latest === undefined) throw new Error("The probe did not render.");
            return latest;
        },
        unmount: async () => {
            await act(async () => root.unmount());
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

const mounted: Mounted[] = [];

afterEach(async () => {
    while (mounted.length > 0) await mounted.pop()!.unmount();
    resetProjects();
});

function withMount(bridge: Bridge): Promise<Mounted> {
    return mount(bridge).then((value) => {
        mounted.push(value);
        return value;
    });
}

test("loadProjects reads the first page and Show more appends the next", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    const calls: string[] = [];
    const bridge: Bridge = async (name, payload) => {
        calls.push(name);
        if (payload.cursor !== undefined) return page([summary(51), summary(52)], 52, null);
        return page([summary(1), summary(2)], 52, cursor);
    };
    const view = await withMount(bridge);
    expect(view.state().status).toBe("ready");
    expect(view.state().projects.map((project) => project.id)).toEqual(["project-1", "project-2"]);
    await act(async () => showMoreProjects());
    await flush();
    expect(calls).toEqual(["list", "list"]);
    expect(view.state().projects.map((project) => project.id)).toEqual(["project-1", "project-2", "project-51", "project-52"]);
    expect(view.state().pagesLoaded).toBe(2);
    expect(view.state().nextCursor).toBeNull();
});

test("a first-page failure reports an error and an append failure keeps the list", async () => {
    let fail = true;
    const bridge: Bridge = async () => {
        if (fail) return { ok: false, reason: "the list is unavailable" };
        return page([summary(1)], 2, { updated_at: 1, id: "project-1" });
    };
    const broken = await withMount(bridge);
    await flush();
    expect(broken.state().status).toBe("error");
    await broken.unmount();
    mounted.pop();

    fail = false;
    let appends = 0;
    const second: Bridge = async (_name, payload) => {
        if (payload.cursor !== undefined) {
            appends += 1;
            return { ok: false, reason: "the next page failed" };
        }
        return page([summary(1)], 2, { updated_at: 1, id: "project-1" });
    };
    const view = await withMount(second);
    expect(view.state().status).toBe("ready");
    await act(async () => showMoreProjects());
    await flush();
    expect(appends).toBe(1);
    expect(view.state().status).toBe("ready");
    expect(view.state().projects.map((project) => project.id)).toEqual(["project-1"]);
    expect(view.state().loadingMore).toBe(false);
});

test("a reset during a read drops the answer", async () => {
    let answer: ((value: ProjectsResult<unknown>) => void) | undefined;
    const bridge: Bridge = () => new Promise((resolve) => { answer = resolve; });
    const view = await withMount(bridge);
    expect(view.state().status).toBe("loading");
    await act(async () => resetProjects());
    expect(view.state().status).toBe("idle");
    await act(async () => {
        answer?.(page([summary(1)], 1, null));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.state().status).toBe("idle");
    expect(view.state().projects).toEqual([]);
});

test("collapsing drops appended pages but keeps pinned summaries", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    const firstPage = Array.from({ length: 50 }, (_, index) => summary(index + 1));
    const bridge: Bridge = async (name, payload) => {
        if (name === "get") return { ok: true, value: record("project-55", "Project 55") };
        if (payload.cursor !== undefined) return page([summary(51)], 51, null);
        return page(firstPage, 51, cursor);
    };
    const view = await withMount(bridge);
    await act(async () => showMoreProjects());
    await flush();
    await act(async () => ensurePinnedProjects(["project-55"]));
    await flush(10);
    expect(view.state().pagesLoaded).toBe(2);
    expect(view.state().pinnedProjects.get("project-55")?.title).toBe("Project 55");

    await act(async () => collapseProjects());
    expect(view.state().status).toBe("ready");
    expect(view.state().projects).toHaveLength(50);
    expect(view.state().projects.some((project) => project.id === "project-51")).toBe(false);
    expect(view.state().pagesLoaded).toBe(1);
    expect(view.state().nextCursor).toEqual(cursor);
    expect(view.state().pinnedProjects.get("project-55")?.title).toBe("Project 55");
    expect(pinnedProjectList(view.state().projects, view.state().pinnedProjects, ["project-55"]).map((project) => project.id))
        .toEqual(["project-55"]);
});

test("collapsing during Show more drops the late page", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    let answer: ((value: ProjectsResult<unknown>) => void) | undefined;
    const bridge: Bridge = async (_name, payload) => {
        if (payload.cursor !== undefined) return new Promise((resolve) => { answer = resolve; });
        return page([summary(1)], 51, cursor);
    };
    const view = await withMount(bridge);
    await act(async () => showMoreProjects());
    expect(view.state().loadingMore).toBe(true);

    await act(async () => collapseProjects());
    expect(view.state().pagesLoaded).toBe(1);
    await act(async () => {
        answer?.(page([summary(51)], 51, null));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.state().projects.map((project) => project.id)).toEqual(["project-1"]);
    expect(view.state().pagesLoaded).toBe(1);
    expect(view.state().loadingMore).toBe(false);
});

test("a reset keeps pinned summaries until the view closes", async () => {
    const bridge: Bridge = async (name) => {
        if (name === "get") return { ok: true, value: record("project-55", "Project 55") };
        return page([summary(1)], 1, null);
    };
    const view = await withMount(bridge);
    await act(async () => ensurePinnedProjects(["project-55"]));
    await flush(10);
    expect(view.state().pinnedProjects.get("project-55")?.title).toBe("Project 55");
    await act(async () => resetProjects());
    expect(view.state().pinnedProjects.get("project-55")?.title).toBe("Project 55");
    expect(pinnedProjectList([], view.state().pinnedProjects, ["project-55"]).map((project) => project.id))
        .toEqual(["project-55"]);
});

test("unmounting the view drops appended pages and keeps pinned summaries", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    const firstPage = Array.from({ length: 50 }, (_, index) => summary(index + 1));
    const bridge: Bridge = async (name, payload) => {
        if (name === "get") return { ok: true, value: record("project-55", "Project 55") };
        if (payload.cursor !== undefined) return page([summary(51)], 51, null);
        return page(firstPage, 51, cursor);
    };
    const first = await withMount(bridge);
    await act(async () => showMoreProjects());
    await flush();
    await act(async () => ensurePinnedProjects(["project-55"]));
    await flush(10);
    expect(first.state().pagesLoaded).toBe(2);

    await first.unmount();
    mounted.pop();
    const second = await withMount(bridge);
    expect(second.state().pagesLoaded).toBe(1);
    expect(second.state().projects).toHaveLength(50);
    expect(second.state().pinnedProjects.get("project-55")?.title).toBe("Project 55");
});

test("a pinned project the host no longer has is hidden but keeps its pin", async () => {
    const bridge: Bridge = async (name) => {
        if (name === "get") return { ok: false, reason: "unknown project project-gone" };
        return page([summary(1)], 1, null);
    };
    const view = await withMount(bridge);
    await act(async () => ensurePinnedProjects(["project-gone"]));
    await flush(10);
    expect(view.state().pinnedProjects.get("project-gone")).toBeNull();
    expect(pinnedProjectList(view.state().projects, view.state().pinnedProjects, ["project-gone"])).toEqual([]);
});

test("a reload keeps the number of pages already loaded", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-2" };
    let lists = 0;
    const bridge: Bridge = async (_name, payload) => {
        lists += 1;
        if (payload.cursor !== undefined) return page([summary(51)], 51, null);
        return page([summary(1), summary(2)], 51, cursor);
    };
    const view = await withMount(bridge);
    await act(async () => showMoreProjects());
    await flush();
    expect(view.state().pagesLoaded).toBe(2);

    await act(async () => reloadProjects());
    await flush(10);
    expect(lists).toBe(4);
    expect(view.state().pagesLoaded).toBe(2);
    expect(view.state().projects.map((project) => project.id)).toEqual(["project-1", "project-2", "project-51"]);
    expect(view.state().nextCursor).toBeNull();
});

test("loadProjects still does not reload a ready list by itself", async () => {
    let calls = 0;
    const bridge: Bridge = async () => {
        calls += 1;
        return page([summary(1)], 1, null);
    };
    const view = await withMount(bridge);
    expect(calls).toBe(1);
    await act(async () => loadProjects());
    expect(calls).toBe(1);
    expect(view.state().status).toBe("ready");
});
