import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { useOpenToolGroup, type OpenGroup, type OpenToolGroup } from "../../clients/ui/src/views/useOpenToolGroup.ts";

interface Loaded {
    readonly part: string;
    readonly cursor?: { readonly component: number; readonly part: number };
}

interface Env {
    summary: unknown;
    page: unknown;
    loads: Loaded[];
    refresh: () => Promise<unknown>;
    turnEnd: number;
    result?: OpenToolGroup;
}

const ARC: OpenGroup = { key: "arc", kind: "core" };
const WEB: OpenGroup = { key: "web", kind: "mcp" };

const GROUPS = [
    { key: "arc", kind: "core", name: "Arc", start: 0, always: 1, estimatedTokens: 120, off: [] },
    { key: "web", kind: "mcp", name: "Web", start: 1, always: 0, estimatedTokens: 0, off: [{ reason: "not_in_agent_list", count: 1, agents: ["reviewer"] }] },
];

const ARC_ITEM = { name: "arc_task_list", estimatedTokens: 120, group: "arc", groupName: "Arc", groupKind: "core", state: "always" };
const WEB_ITEM = { name: "web_fetch", estimatedTokens: 0, group: "web", groupName: "Web", groupKind: "mcp", state: "off", reason: "not_in_agent_list", agents: ["reviewer"] };

function summary(snapshot: string) {
    return { ok: true, type: "context_report", part: "summary", snapshot, projection_available: true, categories: [], inventory: { custom_agents: 0, tools: 2, tool_groups: GROUPS } };
}

function reply(snapshot: string, items: unknown[]) {
    return {
        status: "ready",
        failed: false,
        snapshot,
        requested: snapshot,
        first: true,
        page: { ok: true, type: "context_report", part: "tool-inventory", snapshot, items },
    };
}

function Probe({ env }: { readonly env: Env }) {
    env.result = useOpenToolGroup({
        summary: env.summary as never,
        page: env.page as never,
        loadPage: (part, cursor) => {
            env.loads.push({ part, cursor });
            env.page = { status: "loading", pending: true };
        },
        releasePage: () => undefined,
        refreshSummary: () => env.refresh() as never,
        turnEnd: env.turnEnd,
    });
    return null;
}

interface Mounted {
    readonly env: Env;
    readonly flush: () => Promise<void>;
    readonly rerender: () => Promise<void>;
    readonly toggle: (group: OpenGroup) => Promise<void>;
    readonly close: () => Promise<void>;
}

function mount(snapshot: string): Mounted {
    const window = new Window();
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        Node: window.Node,
        Event: window.Event,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root: Root = createRoot(container as unknown as HTMLElement);
    const env: Env = {
        summary: summary(snapshot),
        page: undefined,
        turnEnd: 0,
        loads: [],
        refresh: async () => summary(snapshot),
    };
    const rerender = async (): Promise<void> => {
        await act(async () => { root.render(<Probe env={env} />); });
    };
    const flush = async (): Promise<void> => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    };
    return {
        env,
        flush,
        rerender,
        toggle: async (group) => {
            await rerender();
            await act(async () => { env.result?.toggle(group); });
            await flush();
        },
        close: async () => {
            await act(async () => root.unmount());
            await window.happyDOM.close();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

test("a first page without the group retries from a refreshed summary and shows its tools", async () => {
    const view = mount("s1");
    view.env.refresh = async () => summary("s2");
    await view.toggle(ARC);
    view.env.page = reply("s1", [WEB_ITEM]);
    await view.rerender();
    await view.flush();
    expect(view.env.loads.at(-1)).toEqual({ part: "tool-inventory", cursor: { component: 0, part: 0 } });
    view.env.summary = summary("s2");
    view.env.page = reply("s2", [ARC_ITEM]);
    await view.rerender();
    await view.flush();
    expect(view.env.result?.status).toBe("ready");
    expect(view.env.result?.tools.map((tool) => tool.name)).toEqual(["arc_task_list"]);
    await view.close();
});

test("a page without the group and an unchanged snapshot ends in unavailable", async () => {
    const view = mount("s1");
    await view.toggle(ARC);
    view.env.page = reply("s1", [WEB_ITEM]);
    await view.rerender();
    await view.flush();
    expect(view.env.result?.status).toBe("unavailable");
    expect(view.env.loads).toHaveLength(1);
    await view.close();
});

test("a stale reply followed by a failed summary refresh ends in unavailable", async () => {
    const view = mount("s1");
    view.env.refresh = async () => undefined;
    await view.toggle(ARC);
    view.env.page = { status: "ready", failed: true, stale: true, requested: "s1" };
    await view.rerender();
    await view.flush();
    expect(view.env.result?.status).toBe("unavailable");
    expect(view.env.loads).toHaveLength(1);
    await view.close();
});

test("closing during a pending retry drops the retry", async () => {
    const view = mount("s1");
    let resolveRefresh: (value: unknown) => void = () => undefined;
    view.env.refresh = () => new Promise((resolve) => { resolveRefresh = resolve; });
    await view.toggle(ARC);
    view.env.page = reply("s1", [WEB_ITEM]);
    await view.rerender();
    await view.flush();
    await view.toggle(ARC);
    await act(async () => { resolveRefresh(summary("s2")); });
    await view.flush();
    expect(view.env.result?.open).toBeUndefined();
    expect(view.env.result?.status).toBe("idle");
    expect(view.env.loads).toHaveLength(1);
    await view.close();
});

test("a quick switch shows only the group opened last", async () => {
    const view = mount("s1");
    await view.toggle(ARC);
    await view.toggle(WEB);
    view.env.page = { status: "loading", pending: true, requested: "s1" };
    await view.rerender();
    await view.flush();
    view.env.page = reply("s1", [WEB_ITEM]);
    await view.rerender();
    await view.flush();
    expect(view.env.result?.open?.key).toBe("web");
    expect(view.env.result?.status).toBe("ready");
    expect(view.env.result?.tools.map((tool) => tool.name)).toEqual(["web_fetch"]);
    await view.close();
});

test("a turn end reload keeps every tool on screen until the whole group has arrived", async () => {
    const view = mount("s1");
    const second = { ...ARC_ITEM, name: "arc_task_get" };
    const paged = (items: unknown[], next?: { component: number; part: number }) => {
        const answer = reply("s1", items);
        return { ...answer, page: { ...answer.page, ...(next === undefined ? {} : { next }) } };
    };
    const arrive = async (page: unknown): Promise<void> => {
        view.env.page = page;
        await view.rerender();
        await view.flush();
    };
    const shown = () => view.env.result?.tools.map((tool) => tool.name);
    await view.toggle(ARC);
    await arrive(paged([ARC_ITEM], { component: 1, part: 0 }));
    await arrive(paged([second]));
    expect(shown()).toEqual(["arc_task_list", "arc_task_get"]);

    view.env.turnEnd = 1;
    await view.rerender();
    await arrive(paged([ARC_ITEM], { component: 1, part: 0 }));
    expect(shown()).toEqual(["arc_task_list", "arc_task_get"]);
    await arrive(paged([second]));
    expect(shown()).toEqual(["arc_task_list", "arc_task_get"]);
    await view.close();
});

test("a turn that ends while a group is still arriving does not shorten the list", async () => {
    const view = mount("s1");
    const named = (name: string) => ({ ...ARC_ITEM, name });
    const arrive = async (items: unknown[], nextComponent?: number): Promise<void> => {
        const answer = reply("s1", items);
        const next = nextComponent === undefined ? {} : { next: { component: nextComponent, part: 0 } };
        view.env.page = { ...answer, page: { ...answer.page, ...next } };
        await view.rerender();
        await view.flush();
    };
    const count = () => view.env.result?.tools.length;
    await view.toggle(ARC);
    await arrive([named("arc_one")], 1);
    await arrive([named("arc_two")], 2);
    expect(count()).toBe(2);

    view.env.turnEnd = 1;
    await view.rerender();
    await arrive([named("arc_one")], 1);
    expect(count()).toBe(2);
    await arrive([named("arc_two")], 2);
    await arrive([named("arc_three")]);
    expect(count()).toBe(3);
    await view.close();
});
