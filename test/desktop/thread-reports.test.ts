import { afterEach, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { installDOM } from "../dom.ts";
import type { ProjectRecord, ProjectRequestName, ProjectsResult } from "../../clients/ui/src/protocol/projects.ts";
import {
    loadProjectThreadReports,
    subscribeThreadReports,
    threadReportsFromRecord,
    threadReportsSnapshot,
    useProjectThreadReports,
} from "../../clients/ui/src/projects/threadReports.ts";

function record(sessions: ProjectRecord["sessions"], id = "project-1"): ProjectRecord {
    return {
        schema_version: 1,
        id,
        title: "Crow chart",
        ask: "",
        folders: [],
        created_at: 1,
        updated_at: 2,
        sessions,
        values: {},
    };
}

function reply(status: "needs_you" | "done" = "needs_you"): ProjectsResult<unknown> {
    return {
        ok: true,
        value: record([
            { id: "coordinator-1", role: "coordinator", values: {} },
            { id: "thread-crow", role: "thread", values: {}, status, summary: "Choose a method.", reported_at: 30 },
        ]),
    };
}

type ProjectsBridge = (name: ProjectRequestName, payload: Record<string, unknown>) => Promise<ProjectsResult<unknown>>;

interface Bridge {
    readonly calls: string[];
    readonly waiting: ((value: ProjectsResult<unknown>) => void)[];
}

function bridge(): Bridge {
    const calls: string[] = [];
    const waiting: ((value: ProjectsResult<unknown>) => void)[] = [];
    const projects: ProjectsBridge = (_name, payload) => new Promise((resolve) => {
        calls.push(String(payload.id));
        waiting.push(resolve);
    });
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: { projects } });
    return { calls, waiting };
}

async function tick(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
}

const cleanups: (() => void)[] = [];

function useDom(): void {
    cleanups.push(installDOM());
}

afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
});

test("@core a record's thread reports are keyed by thread and skip coordinators and threads with none", () => {
    const reports = threadReportsFromRecord(record([
        { id: "coordinator-1", role: "coordinator", values: {} },
        { id: "thread-crow", role: "thread", values: {}, status: "needs_you", summary: "Choose a method.", reported_at: 30 },
        { id: "thread-chores", role: "thread", values: {} },
    ]));
    expect([...reports]).toEqual([
        ["thread-crow", { status: "needs_you" }],
    ]);
});

test("@core a mounted view reads reports once", async () => {
    const restore = installDOM();
    const previousAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    cleanups.push(() => {
        if (previousAct === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
        else Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
        restore();
    });
    const held = bridge();
    function Probe({ id }: { readonly id: string }) {
        const reports = useProjectThreadReports(id);
        return createElement("span", { "data-state": reports("thread-crow")?.status ?? "none" });
    }
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);

    try {
        await act(async () => root.render(createElement(Probe, { id: "project-1" })));
        expect(held.calls).toEqual(["project-1"]);
        await act(async () => {
            held.waiting[0]!(reply());
            await tick();
        });
        expect(element.querySelector("span")?.getAttribute("data-state")).toBe("needs_you");
    } finally {
        await act(async () => root.unmount());
    }
    expect(held.calls).toEqual(["project-1"]);
    expect(threadReportsSnapshot().projectId).toBeUndefined();
});

test("@core a revision change reads reports once and an unchanged revision reads none", async () => {
    const restore = installDOM();
    const previousAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    cleanups.push(() => {
        if (previousAct === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
        else Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
        restore();
    });
    const held = bridge();
    function Probe({ revision }: { readonly revision: string }) {
        const reports = useProjectThreadReports("project-1", revision);
        return createElement("span", { "data-state": reports("thread-crow")?.status ?? "none" });
    }
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);

    try {
        await act(async () => root.render(createElement(Probe, { revision: "a" })));
        expect(held.calls).toEqual(["project-1"]);
        await act(async () => {
            held.waiting[0]!(reply());
            await tick();
        });
        await act(async () => root.render(createElement(Probe, { revision: "a" })));
        expect(held.calls).toEqual(["project-1"]);

        await act(async () => root.render(createElement(Probe, { revision: "b" })));
        expect(held.calls).toEqual(["project-1", "project-1"]);
        await act(async () => {
            held.waiting[1]!(reply("done"));
            await tick();
        });
        expect(element.querySelector("span")?.getAttribute("data-state")).toBe("done");
        await act(async () => root.render(createElement(Probe, { revision: "b" })));
        expect(held.calls).toEqual(["project-1", "project-1"]);
    } finally {
        await act(async () => root.unmount());
    }
});

test("@core a burst of reads keeps one in flight plus one queued", async () => {
    useDom();
    const held = bridge();
    const off = subscribeThreadReports(() => {});
    cleanups.push(off);

    loadProjectThreadReports("project-1");
    loadProjectThreadReports("project-1");
    loadProjectThreadReports("project-1");
    expect(held.calls).toEqual(["project-1"]);

    held.waiting[0]!(reply());
    await tick();
    expect(held.calls).toEqual(["project-1", "project-1"]);

    held.waiting[1]!(reply());
    await tick();
    expect(held.calls).toEqual(["project-1", "project-1"]);
    off();
});

test("@core a read for another project starts after the one in flight", async () => {
    useDom();
    const held = bridge();
    const off = subscribeThreadReports(() => {});
    cleanups.push(off);

    loadProjectThreadReports("project-a");
    loadProjectThreadReports("project-b");
    expect(held.calls).toEqual(["project-a"]);

    held.waiting[0]!(reply("needs_you"));
    await tick();
    expect(held.calls).toEqual(["project-a", "project-b"]);

    held.waiting[1]!(reply("done"));
    await tick();
    expect(threadReportsSnapshot().projectId).toBe("project-b");
    expect(threadReportsSnapshot().reports.get("thread-crow")).toEqual({ status: "done" });
    off();
});

test("@core the cache drops when the last listener leaves and a late reply is ignored", async () => {
    useDom();
    const held = bridge();
    const off = subscribeThreadReports(() => {});
    cleanups.push(off);

    loadProjectThreadReports("project-1");
    expect(held.calls).toEqual(["project-1"]);
    off();
    expect(threadReportsSnapshot().projectId).toBeUndefined();

    held.waiting[0]!(reply());
    await tick();
    expect(threadReportsSnapshot().projectId).toBeUndefined();
});
