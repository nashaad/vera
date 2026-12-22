import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { clearActiveSession, publishActiveSession, type ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import type { ContextState } from "../../clients/ui/src/session/model.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { ContextView } from "../../clients/ui/src/views/ContextView.tsx";

interface FakeGroup {
    readonly key: string;
    readonly kind: "core" | "mcp";
    readonly name: string;
    start: number;
    readonly always: number;
    readonly onDemand?: number;
    readonly estimatedTokens: number;
    readonly off: readonly { readonly reason: string; readonly count: number; readonly agents?: readonly string[] }[];
}

const TOOLS = [
    { name: "arc_task_list", estimatedTokens: 120, group: "arc", groupName: "Arc", groupKind: "core", state: "always" },
    { name: "arc_task_get", estimatedTokens: 80, group: "arc", groupName: "Arc", groupKind: "core", state: "always" },
    { name: "web_fetch", estimatedTokens: 0, group: "web", groupName: "Web", groupKind: "mcp", state: "off", reason: "not_in_agent_list", agents: ["reviewer"] },
];

function inventoryLabels(container: HTMLElement): string[] {
    return [...container.querySelectorAll(".context-view-inventory .context-view-category, .context-view-inventory button")]
        .map((row) => (row.textContent ?? "").replace(/^[▸▾]\s*/, "").replace(/\d[\d,.]*$/, "").trim());
}

function groups(web: number): FakeGroup[] {
    return [
        { key: "arc", kind: "core", name: "Arc", start: 0, always: 2, estimatedTokens: 200, off: [] },
        { key: "web", kind: "mcp", name: "Web", start: web, always: 0, estimatedTokens: 0, off: [{ reason: "not_in_agent_list", count: 1, agents: ["reviewer"] }] },
    ];
}

function summary(snapshot: string, toolGroups: FakeGroup[] | undefined) {
    return {
        ok: true as const,
        type: "context_report" as const,
        part: "summary" as const,
        snapshot,
        projection_available: true,
        categories: [{ label: "System tools" as const, tokens: 200, count: 2 }],
        inventory: { custom_agents: 1, tools: 3, ...(toolGroups === undefined ? { extension_tools: 2 } : { tool_groups: toolGroups }) },
    };
}

interface Harness {
    readonly container: HTMLElement;
    readonly tree: (agent?: string) => void;
    readonly setSummary: (next: { snapshot: string; toolGroups: FakeGroup[] | undefined }) => void;
    readonly publish: (tokens: number, status: "idle" | "working") => Promise<void>;
    readonly settle: (ms?: number) => Promise<void>;
    readonly toolRequests: { snapshot: string; start: number | undefined }[];
    readonly text: () => string;
    readonly button: (label: string) => HTMLElement;
    readonly close: () => Promise<void>;
}

function mount(initial: { snapshot: string; toolGroups: FakeGroup[] | undefined }): Harness {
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

    let current = initial;
    const toolRequests: Harness["toolRequests"] = [];
    const bridge = {
        contextReport: (_agentId: string, request: { part: string; snapshot?: string; cursor?: { component: number } }) => {
            if (request.part === "summary") return Promise.resolve(summary(current.snapshot, current.toolGroups));
            if (request.part !== "tool-inventory") return Promise.resolve({ ok: false, kind: "unavailable" });
            const start = request.cursor?.component;
            toolRequests.push({ snapshot: request.snapshot ?? "", start });
            if (request.snapshot !== current.snapshot) return Promise.resolve({ ok: false, kind: "stale" });
            const items = TOOLS.slice(start ?? 0, (start ?? 0) + 40);
            return new Promise((resolve) => setTimeout(() => resolve({ ok: true, type: "context_report", part: "tool-inventory", snapshot: current.snapshot, items }), 5));
        },
    } as unknown as DesktopBridge;

    const measurement: ContextState = {
        tokens: 800,
        capacity: 10_000,
        estimated: true,
        components: [{ kind: "message", id: "message-1", source: "user", displayName: "message-1", estimatedTokens: 800 }],
    };
    const session = (tokens: number, status: "idle" | "working"): ActiveSession => ({
        bridge,
        agentId: "session",
        contentId: "content",
        pane: "main",
        title: "Session",
        chat: false,
        watch: { ...initialWatch("session"), status, context: { ...measurement, tokens } },
        send: () => undefined,
        start: () => undefined,
    });
    const publish = async (tokens: number, status: "idle" | "working"): Promise<void> => {
        await act(async () => { publishActiveSession(session(tokens, status)); });
    };
    const settle = async (ms = 0): Promise<void> => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
    };
    const root = createRoot(container as unknown as HTMLElement);
    const text = (): string => container.textContent ?? "";
    const button = (label: string): HTMLElement => {
        const found = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes(label));
        if (found === undefined) throw new Error(`No button named ${label}`);
        return found as unknown as HTMLElement;
    };
    return {
        container: container as unknown as HTMLElement,
        tree: () => undefined,
        setSummary: (next) => { current = next; },
        publish,
        settle,
        toolRequests,
        text,
        button,
        close: async () => {
            await act(async () => root.unmount());
            clearActiveSession("content");
            await window.happyDOM.close();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
        mountRoot: async () => {
            await publish(800, "working");
            await act(async () => root.render(<ContextView visible />));
            await settle(20);
        },
    } as Harness & { mountRoot: () => Promise<void> };
}

test("tools section opens one group at a time and releases it on close", async () => {
    const harness = mount({ snapshot: "s1", toolGroups: groups(2) }) as Harness & { mountRoot: () => Promise<void> };
    try {
        await harness.mountRoot();
        expect(harness.text()).toContain("Always sent");
        expect(inventoryLabels(harness.container)).not.toContain("Extension tools");
        await act(async () => harness.button("Arc").click());
        await harness.settle(20);
        expect(harness.text()).toContain("arc_task_list");
        expect(harness.button("Arc").getAttribute("aria-expanded")).toBe("true");

        await act(async () => harness.button("Web").click());
        await harness.settle(20);
        expect(harness.text()).not.toContain("arc_task_list");
        expect(harness.text()).toContain("web_fetch");
        expect(harness.text()).toContain("Not allowed for reviewer");
        expect(harness.button("Arc").getAttribute("aria-expanded")).toBe("false");

        await act(async () => harness.button("Web").click());
        await harness.settle(20);
        expect(harness.text()).not.toContain("web_fetch");
        expect(harness.toolRequests.map((request) => request.start)).toEqual([0, 2]);
    } finally {
        await harness.close();
    }
});

test("a group missing from its first page loads from one fresh summary, without another turn", async () => {
    const harness = mount({ snapshot: "s1", toolGroups: groups(0) }) as Harness & { mountRoot: () => Promise<void> };
    try {
        await harness.mountRoot();
        harness.setSummary({ snapshot: "s2", toolGroups: groups(2) });
        await act(async () => harness.button("Web").click());
        await harness.settle(80);
        expect(harness.text()).toContain("web_fetch");
        expect(harness.toolRequests.at(-1)?.start).toBe(2);
    } finally {
        await harness.close();
    }
});

test("an older host without tool groups keeps the extension tools row and no section", async () => {
    const harness = mount({ snapshot: "s1", toolGroups: undefined }) as Harness & { mountRoot: () => Promise<void> };
    try {
        await harness.mountRoot();
        expect(inventoryLabels(harness.container)).toContain("Extension tools");
        expect(harness.text()).not.toContain("Always sent");
        expect(harness.container.querySelector(".context-tools")).toBeNull();
    } finally {
        await harness.close();
    }
});

test("an open group stays open through a working refresh and reloads at turn end", async () => {
    const harness = mount({ snapshot: "s1", toolGroups: groups(2) }) as Harness & { mountRoot: () => Promise<void> };
    try {
        await harness.mountRoot();
        await act(async () => harness.button("Arc").click());
        await harness.settle(20);
        expect(harness.text()).toContain("arc_task_get");

        harness.setSummary({ snapshot: "s2", toolGroups: groups(2) });
        for (const tokens of [900, 950]) {
            await harness.publish(tokens, "working");
            await harness.settle(20);
            expect(harness.text()).toContain("arc_task_get");
        }
        expect(harness.toolRequests.length).toBe(1);

        await harness.publish(1000, "idle");
        await harness.settle(80);
        expect(harness.text()).toContain("arc_task_get");
        expect(harness.button("Arc").getAttribute("aria-expanded")).toBe("true");
        expect(harness.toolRequests.at(-1)?.snapshot).toBe("s2");
    } finally {
        await harness.close();
    }
});

function groupsWithSmallerNotes(): FakeGroup[] {
    const largest = [1, 2, 3, 4, 5].map((index) => ({ key: `g${index}`, kind: "core" as const, name: `Group ${index}`, start: index, always: 10 - index, estimatedTokens: 1000 - index, off: [] }));
    return [...largest, { key: "notes", kind: "core", name: "Notes", start: 6, always: 1, estimatedTokens: 100, off: [{ reason: "ships_off", count: 3 }] }];
}

test("the closed smaller-groups row shows the partly-off note, and an open row shows it under its group only", async () => {
    const note = "3 other Notes tools are off by default";
    const harness = mount({ snapshot: "s1", toolGroups: groupsWithSmallerNotes() }) as Harness & { mountRoot: () => Promise<void> };
    try {
        await harness.mountRoot();
        expect(harness.button("1 smaller group").textContent).toContain(note);

        await act(async () => harness.button("1 smaller group").click());
        await harness.settle(20);
        expect(harness.button("1 smaller group").textContent).not.toContain(note);
        const nested = harness.container.querySelector(".context-tools-nested");
        expect(nested?.textContent).toContain(note);
    } finally {
        await harness.close();
    }
});

test("a collapsed Tools heading shows the always-sent total beside its name, and an expanded one does not", async () => {
    const harness = mount({ snapshot: "s1", toolGroups: groups(0) }) as Harness & { mountRoot: () => Promise<void> };
    const toggle = () => harness.container.querySelector<HTMLElement>(".context-tools .context-section-toggle");
    const total = () => harness.container.querySelector(".context-tools-heading-total")?.textContent ?? null;
    try {
        await harness.mountRoot();
        expect(total()).toBeNull();
        expect(harness.container.querySelector(".context-tools-total")?.textContent).toContain("Always sent");

        await act(async () => toggle()!.click());
        await harness.settle(20);
        expect(total()).toBe("200");
        expect(toggle()!.textContent).toBe("▸ Tools");
        expect(toggle()!.getAttribute("aria-expanded")).toBe("false");
        expect(harness.container.querySelector(".context-tools-total")).toBeNull();

        await act(async () => toggle()!.click());
        await harness.settle(20);
        expect(total()).toBeNull();
        expect(toggle()!.getAttribute("aria-expanded")).toBe("true");
    } finally {
        await harness.close();
    }
});

test("a group loaded on demand has its own section and its tools say On demand", async () => {
    const onDemand: FakeGroup = { key: "artifacts", kind: "core", name: "Artifacts", start: 3, always: 0, onDemand: 1, estimatedTokens: 0, off: [] };
    TOOLS.push({ name: "artifact_read", estimatedTokens: 90, group: "artifacts", groupName: "Artifacts", groupKind: "core", state: "on_demand" });
    const harness = mount({ snapshot: "s1", toolGroups: [...groups(2), onDemand] }) as Harness & { mountRoot: () => Promise<void> };
    try {
        await harness.mountRoot();
        expect(harness.text()).toContain("On demand");
        await act(async () => harness.button("Artifacts").click());
        await harness.settle(20);
        const row = [...harness.container.querySelectorAll(".context-tools-note")].map((note) => note.textContent);
        expect(harness.text()).toContain("artifact_read");
        expect(row).toContain("On demand");
    } finally {
        TOOLS.pop();
        await harness.close();
    }
});
