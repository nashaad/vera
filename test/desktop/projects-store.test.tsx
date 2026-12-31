import { afterEach, expect, jest, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import type { ProjectListCursor, ProjectRequestName, ProjectsResult, ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import {
    canShowMoreProjects,
    ensurePinnedProjects,
    loadProjects,
    pinnedProjectList,
    PROJECT_EVENT_RELOAD_MS,
    PROJECT_RELOAD_DEBOUNCE_MS,
    reloadProjects,
    refreshPinnedProject,
    requestProjectSessionReload,
    releaseExtraProjectPages,
    requestProjectsReload,
    resetProjects,
    showMoreProjects,
    useWindowProjects,
    type ProjectsState,
} from "../../clients/ui/src/projects/store.ts";
import { MAX_PINS } from "../../clients/ui/src/protocol/pins.ts";
import { HOST_POLL_MS } from "../../clients/ui/src/state/frameBudget.ts";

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
    latest = useWindowProjects(true);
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

test("Show more stops at the 200 project cap", async () => {
    let pageNumber = 0;
    const calls: Array<Record<string, unknown>> = [];
    const bridge: Bridge = async (_name, payload) => {
        calls.push(payload);
        const start = pageNumber * 50;
        pageNumber += 1;
        const projects = Array.from({ length: 50 }, (_, index) => summary(start + index + 1));
        const next = start + 50 < 250 ? { updated_at: start + 50, id: `project-${start + 50}` } : null;
        return page(projects, 250, next);
    };
    const view = await withMount(bridge);
    for (let click = 0; click < 5; click += 1) {
        await act(async () => showMoreProjects());
        await flush();
    }
    expect(view.state().projects).toHaveLength(200);
    expect(view.state().nextCursor).toBeNull();
    expect(canShowMoreProjects(view.state())).toBe(false);
    expect(calls).toHaveLength(4);
});

test("a reload stops at the cap, clears the cursor and reads no further pages", async () => {
    let full = false;
    let reloadCalls = 0;
    const bridge: Bridge = async (_name, payload) => {
        const start = payload.cursor === undefined
            ? 0
            : Number((payload.cursor as ProjectListCursor).id.slice("project-".length));
        if (full) reloadCalls += 1;
        const projects = Array.from({ length: 50 }, (_, index) => {
            const project = summary(start + index + 1);
            if (full || index === 0) return project;
            return { ...project, sessions: Array.from({ length: 101 }, (_, ref) => ({ id: `s-${ref}`, role: "thread" as const })) };
        });
        return page(projects, 400, { updated_at: start + 50, id: `project-${start + 50}` });
    };
    const view = await withMount(bridge);
    for (let click = 0; click < 7; click += 1) {
        await act(async () => showMoreProjects());
        await flush();
    }
    expect(view.state().pagesLoaded).toBe(8);
    expect(view.state().projects).toHaveLength(8);

    full = true;
    await act(async () => reloadProjects());
    await flush(10);
    expect(reloadCalls).toBe(4);
    expect(view.state().projects).toHaveLength(200);
    expect(view.state().pagesLoaded).toBe(4);
    expect(view.state().nextCursor).toBeNull();
    expect(canShowMoreProjects(view.state())).toBe(false);
});

test("a reload trims rows past the cap when pages drop rows", async () => {
    const bridge: Bridge = async (_name, payload) => {
        const start = payload.cursor === undefined
            ? 0
            : Number((payload.cursor as ProjectListCursor).id.slice("project-".length));
        const projects = Array.from({ length: 50 }, (_, index) => {
            const project = summary(start + index + 1);
            if (index < 49) return project;
            return { ...project, sessions: Array.from({ length: 101 }, (_, ref) => ({ id: `s-${ref}`, role: "thread" as const })) };
        });
        return page(projects, 400, { updated_at: start + 50, id: `project-${start + 50}` });
    };
    const view = await withMount(bridge);
    for (let click = 0; click < 4; click += 1) {
        await act(async () => showMoreProjects());
        await flush();
    }
    expect(view.state().pagesLoaded).toBe(5);
    expect(view.state().projects).toHaveLength(200);

    await act(async () => reloadProjects());
    await flush(10);
    expect(view.state().projects).toHaveLength(200);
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

test("releasing extra pages drops appended pages but keeps pinned summaries", async () => {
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

    await act(async () => releaseExtraProjectPages(undefined));
    expect(view.state().status).toBe("ready");
    expect(view.state().projects).toHaveLength(50);
    expect(view.state().projects.some((project) => project.id === "project-51")).toBe(false);
    expect(view.state().pagesLoaded).toBe(1);
    expect(view.state().nextCursor).toEqual(cursor);
    expect(view.state().pinnedProjects.get("project-55")?.title).toBe("Project 55");
    expect(pinnedProjectList(view.state().projects, view.state().pinnedProjects, ["project-55"]).map((project) => project.id))
        .toEqual(["project-55"]);
});

test("releasing extra pages keeps the open project and a pinned one from a later page by id", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    const firstPage = Array.from({ length: 50 }, (_, index) => summary(index + 1));
    const later = [summary(51), summary(52), summary(53)];
    const bridge: Bridge = async (_name, payload) => payload.cursor === undefined
        ? page(firstPage, 53, cursor)
        : page(later, 53, null);
    const view = await withMount(bridge);
    await act(async () => showMoreProjects());
    await flush();
    await act(async () => ensurePinnedProjects(["project-52"]));
    await flush();

    await act(async () => releaseExtraProjectPages("project-51"));
    expect(view.state().projects).toHaveLength(50);
    expect([...view.state().pinnedProjects.keys()].sort()).toEqual(["project-51", "project-52"]);
});

test("releasing extra pages during Show more drops the late page", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    let answer: ((value: ProjectsResult<unknown>) => void) | undefined;
    const bridge: Bridge = async (_name, payload) => {
        if (payload.cursor !== undefined) return new Promise((resolve) => { answer = resolve; });
        return page([summary(1)], 51, cursor);
    };
    const view = await withMount(bridge);
    await act(async () => showMoreProjects());
    expect(view.state().loadingMore).toBe(true);

    await act(async () => releaseExtraProjectPages(undefined));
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

test("unmounting the window owner drops appended pages and keeps pinned summaries", async () => {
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

test("a failed reload keeps the loaded rows and Show more", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    let fail = false;
    const bridge: Bridge = async (_name, payload) => {
        if (fail) return { ok: false, reason: "the host is restarting" };
        if (payload.cursor !== undefined) return page([summary(3)], 4, { updated_at: 3, id: "project-3" });
        return page([summary(1), summary(2)], 4, cursor);
    };
    const view = await withMount(bridge);
    await act(async () => showMoreProjects());
    await flush();
    expect(view.state().projects).toHaveLength(3);

    fail = true;
    await act(async () => reloadProjects());
    await flush(10);
    expect(view.state().status).toBe("ready");
    expect(view.state().projects.map((project) => project.id)).toEqual(["project-1", "project-2", "project-3"]);
    expect(canShowMoreProjects(view.state())).toBe(true);
});

test("a reload includes a Show more that is still in flight", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    const pending: Array<(value: ProjectsResult<unknown>) => void> = [];
    const bridge: Bridge = async (_name, payload) => {
        if (payload.cursor !== undefined) return new Promise((resolve) => { pending.push(resolve); });
        return page([summary(1), summary(2)], 4, cursor);
    };
    const view = await withMount(bridge);
    await act(async () => showMoreProjects());
    expect(view.state().loadingMore).toBe(true);
    expect(pending).toHaveLength(1);

    await act(async () => reloadProjects());
    await flush();
    expect(pending).toHaveLength(2);

    await act(async () => {
        pending[0]!(page([summary(3)], 4, { updated_at: 3, id: "project-3" }));
        pending[1]!(page([summary(3)], 4, null));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.state().projects.map((project) => project.id)).toEqual(["project-1", "project-2", "project-3"]);
    expect(view.state().pagesLoaded).toBe(2);
    expect(view.state().loadingMore).toBe(false);
});

test("a reload never shrinks the visible rows while it reads later pages", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    const firstPage = Array.from({ length: 50 }, (_, index) => summary(index + 1));
    let defer = false;
    let answer: ((value: ProjectsResult<unknown>) => void) | undefined;
    const bridge: Bridge = async (_name, payload) => {
        if (payload.cursor !== undefined) {
            if (defer) return new Promise((resolve) => { answer = resolve; });
            return page([summary(51)], 51, null);
        }
        return page(firstPage, 51, cursor);
    };
    const view = await withMount(bridge);
    await act(async () => showMoreProjects());
    await flush();
    expect(view.state().projects).toHaveLength(51);

    defer = true;
    await act(async () => reloadProjects());
    await flush();
    expect(view.state().projects).toHaveLength(51);
    expect(answer).toBeDefined();

    await act(async () => {
        answer?.(page([summary(51)], 51, null));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.state().projects).toHaveLength(51);
});

test("a reload requested during a reload runs once after it", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    const pending: Array<(value: ProjectsResult<unknown>) => void> = [];
    let lists = 0;
    const bridge: Bridge = async (_name, payload) => {
        lists += 1;
        if (lists === 1) return page([summary(1)], 1, cursor);
        return new Promise((resolve) => { pending.push(resolve); });
    };
    const view = await withMount(bridge);
    expect(view.state().status).toBe("ready");

    await act(async () => reloadProjects());
    await act(async () => reloadProjects());
    await flush();
    expect(pending).toHaveLength(1);

    await act(async () => {
        pending[0]!(page([summary(1)], 1, cursor));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(pending).toHaveLength(2);
    await act(async () => {
        pending[1]!(page([summary(1)], 1, cursor));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(lists).toBe(3);
    expect(view.state().status).toBe("ready");
});

test("releasing extra pages during a reload drops the late answer and reloads the first page", async () => {
    const cursor: ProjectListCursor = { updated_at: 1, id: "project-1" };
    const pending: Array<(value: ProjectsResult<unknown>) => void> = [];
    let lists = 0;
    const bridge: Bridge = async (_name, payload) => {
        lists += 1;
        if (lists === 3) return new Promise((resolve) => { pending.push(resolve); });
        if (payload.cursor !== undefined) return page([summary(2)], 2, null);
        return page([summary(1)], 2, cursor);
    };
    const view = await withMount(bridge);
    await act(async () => showMoreProjects());
    await flush();
    expect(view.state().pagesLoaded).toBe(2);

    await act(async () => reloadProjects());
    await flush();
    expect(pending).toHaveLength(1);
    await act(async () => releaseExtraProjectPages(undefined));
    await flush(10);
    await act(async () => {
        pending[0]!(page([summary(9)], 2, null));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.state().pagesLoaded).toBe(1);
    expect(view.state().projects.map((project) => project.id)).toEqual(["project-1"]);
    expect(lists).toBe(4);
});

test("pinned project reads stop at MAX_PINS", async () => {
    const requested: string[] = [];
    const bridge: Bridge = async (name, payload) => {
        if (name === "get") {
            requested.push(payload.id as string);
            return { ok: true, value: record(payload.id as string, "Project") };
        }
        return page([], 0, null);
    };
    const ids = Array.from({ length: MAX_PINS + 3 }, (_, index) => `project-${index}`);
    await withMount(bridge);
    await act(async () => ensurePinnedProjects(ids));
    await flush(20);
    expect(requested).toEqual(ids.slice(-MAX_PINS));
});

test("the open project is read beside a full set of pins without dropping one", async () => {
    const bridge: Bridge = async (name, payload) => name === "get"
        ? { ok: true, value: record(payload.id as string, "Project") }
        : page([], 0, null);
    const pins = Array.from({ length: MAX_PINS }, (_, index) => `project-${index}`);
    const view = await withMount(bridge);
    await act(async () => ensurePinnedProjects(pins, "project-open"));
    await flush(20);
    expect([...view.state().pinnedProjects.keys()].sort()).toEqual([...pins, "project-open"].sort());
});

test("pinnedProjectList keeps only the newest MAX_PINS ids", () => {
    const ids = Array.from({ length: MAX_PINS + 3 }, (_, index) => `project-${index}`);
    const loaded = ids.map((_, index) => summary(index));
    expect(pinnedProjectList(loaded, new Map(), ids).map((project) => project.id)).toEqual(ids.slice(-MAX_PINS));
});

test("a pinned project re-read keeps its summary current after a session event", async () => {
    const gets: string[] = [];
    let sessions: Array<{ readonly id: string; readonly role: "coordinator" | "thread"; readonly values: Record<string, never> }> = [
        { id: "pinned-coordinator", role: "coordinator", values: {} },
    ];
    const bridge: Bridge = async (name, payload) => {
        if (name === "get") {
            gets.push(payload.id as string);
            return { ok: true, value: {
                schema_version: 1,
                id: payload.id as string,
                title: "Pinned far away",
                ask: "",
                created_at: 1,
                updated_at: 2,
                sessions,
                values: {},
            } };
        }
        return page([], 0, null);
    };
    const view = await withMount(bridge);
    await act(async () => ensurePinnedProjects(["project-55"]));
    await flush(10);
    expect(view.state().pinnedProjects.get("project-55")?.sessions).toHaveLength(1);

    sessions = [...sessions, { id: "pinned-thread", role: "thread", values: {} }];
    await act(async () => refreshPinnedProject("project-55"));
    await flush(10);
    expect(gets).toEqual(["project-55", "project-55"]);
    expect(view.state().pinnedProjects.get("project-55")?.sessions).toHaveLength(2);

    await act(async () => refreshPinnedProject("project-unknown"));
    expect(gets).toEqual(["project-55", "project-55"]);
});

test("a refresh during a pinned read queues exactly one more read", async () => {
    const pending: Array<(value: ProjectsResult<unknown>) => void> = [];
    const pinnedSession = { id: "pinned-thread", role: "thread", values: {} };
    const sessionsOf = (count: number) => Array.from({ length: count }, (_, index) => (
        index === 0 ? { id: "pinned-coordinator", role: "coordinator", values: {} } : pinnedSession
    ));
    const pinnedRecord = (sessions: unknown[]): ProjectsResult<unknown> => ({ ok: true, value: {
        schema_version: 1,
        id: "project-77",
        title: "Pinned far away",
        ask: "",
        created_at: 1,
        updated_at: 2,
        sessions,
        values: {},
    } });
    const bridge: Bridge = (name) => {
        if (name !== "get") return Promise.resolve(page([], 0, null));
        return new Promise((resolve) => { pending.push(resolve); });
    };
    const view = await withMount(bridge);
    await act(async () => ensurePinnedProjects(["project-77"]));
    expect(pending).toHaveLength(1);

    // The change lands while the first read is in flight, so that read's answer predates it.
    await act(async () => {
        refreshPinnedProject("project-77");
        refreshPinnedProject("project-77");
    });
    expect(pending).toHaveLength(1);

    await act(async () => pending[0]!(pinnedRecord(sessionsOf(1))));
    await flush(10);
    expect(pending).toHaveLength(2);
    expect(view.state().pinnedProjects.get("project-77")?.sessions).toHaveLength(1);

    await act(async () => pending[1]!(pinnedRecord(sessionsOf(2))));
    await flush(10);
    expect(pending).toHaveLength(2);
    expect(view.state().pinnedProjects.get("project-77")?.sessions).toHaveLength(2);
});

test("unpinning removes a cached pinned project", async () => {
    const bridge: Bridge = async (name) => {
        if (name === "get") return { ok: true, value: record("project-55", "Project 55") };
        return page([], 0, null);
    };
    const view = await withMount(bridge);
    await act(async () => ensurePinnedProjects(["project-55"]));
    await flush(10);
    expect(view.state().pinnedProjects.has("project-55")).toBe(true);

    await act(async () => ensurePinnedProjects([]));
    expect(view.state().pinnedProjects.has("project-55")).toBe(false);
});

test("a reload retries a pinned project cached as missing", async () => {
    let missing = true;
    const bridge: Bridge = async (name) => {
        if (name === "get") {
            return missing
                ? { ok: false, reason: "unknown project project-55" }
                : { ok: true, value: record("project-55", "Project 55") };
        }
        return page([], 0, null);
    };
    const view = await withMount(bridge);
    await act(async () => ensurePinnedProjects(["project-55"]));
    await flush(10);
    expect(view.state().pinnedProjects.get("project-55")).toBeNull();

    missing = false;
    await act(async () => reloadProjects());
    await flush(10);
    expect(view.state().pinnedProjects.has("project-55")).toBe(false);
    await act(async () => ensurePinnedProjects(["project-55"]));
    await flush(10);
    expect(view.state().pinnedProjects.get("project-55")?.title).toBe("Project 55");
});

test("only the exact missing-project reason is cached as missing", async () => {
    const bridge: Bridge = async (name, payload) => {
        if (name === "get") {
            const id = payload.id as string;
            return id === "project-gone"
                ? { ok: false, reason: "unknown project project-gone" }
                : { ok: false, reason: "host error: unknown project project-other" };
        }
        return page([], 0, null);
    };
    const view = await withMount(bridge);
    await act(async () => ensurePinnedProjects(["project-gone", "project-other"]));
    await flush(10);
    expect(view.state().pinnedProjects.get("project-gone")).toBeNull();
    expect(view.state().pinnedProjects.has("project-other")).toBe(false);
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

async function advance(ms: number): Promise<void> {
    await act(async () => {
        jest.advanceTimersByTime(ms);
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
}

test("the session poll plus its debounce delays the project reload by four seconds", async () => {
    let calls = 0;
    const bridge: Bridge = async () => {
        calls += 1;
        return page([summary(1)], 1, null);
    };
    await withMount(bridge);
    expect(calls).toBe(1);

    jest.useFakeTimers();
    try {
        const startedAt = Date.now();
        await advance(HOST_POLL_MS);
        requestProjectsReload();
        await advance(PROJECT_RELOAD_DEBOUNCE_MS - 1);
        expect(calls).toBe(1);
        await advance(1);
        expect(calls).toBe(2);
        expect(Date.now() - startedAt).toBe(HOST_POLL_MS + PROJECT_RELOAD_DEBOUNCE_MS);
    } finally {
        jest.useRealTimers();
    }
});

test("a host project-session event reloads the list after 50 ms, not one second", async () => {
    let calls = 0;
    const bridge: Bridge = async () => {
        calls += 1;
        return page([summary(1)], 1, null);
    };
    await withMount(bridge);
    expect(calls).toBe(1);

    jest.useFakeTimers();
    try {
        const startedAt = Date.now();
        requestProjectSessionReload();
        await advance(PROJECT_EVENT_RELOAD_MS - 1);
        expect(calls).toBe(1);
        await advance(1);
        expect(calls).toBe(2);
        expect(Date.now() - startedAt).toBe(PROJECT_EVENT_RELOAD_MS);
    } finally {
        jest.useRealTimers();
    }
});

test("a project-session event folds into one reload and drops a pending poll reload", async () => {
    let calls = 0;
    const bridge: Bridge = async () => {
        calls += 1;
        return page([summary(1)], 1, null);
    };
    await withMount(bridge);
    expect(calls).toBe(1);

    jest.useFakeTimers();
    try {
        requestProjectsReload();
        requestProjectSessionReload();
        requestProjectSessionReload();
        await advance(PROJECT_EVENT_RELOAD_MS);
        expect(calls).toBe(2);
        await advance(PROJECT_RELOAD_DEBOUNCE_MS);
        expect(calls).toBe(2);
    } finally {
        jest.useRealTimers();
    }
});
