import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { clearActiveSession, publishActiveSession, type ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import type { ContextState } from "../../clients/ui/src/session/model.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { ContextView } from "../../clients/ui/src/views/ContextView.tsx";

function summary(snapshot: string) {
    return {
        ok: true as const,
        type: "context_report" as const,
        part: "summary" as const,
        snapshot,
        projection_available: true,
        categories: [
            { label: "Instructions" as const, tokens: 200, count: 2 },
            { label: "Skills" as const, tokens: 600, count: 50 },
        ],
        inventory: { extension_tools: 3, custom_agents: 2 },
    };
}

function page(part: string, snapshot: string, cursor: boolean) {
    return {
        ok: true as const,
        type: "context_report" as const,
        part: part as "Skills",
        snapshot,
        items: Array.from({ length: 40 }, (_, index) => ({
            name: `skill-${snapshot}-${cursor ? "next-" : ""}${index}`,
            estimatedTokens: 15,
        })),
        ...(cursor ? {} : { next: { component: 40, part: 0 } }),
    };
}

test("context view keeps its summary and expanded rows while context updates", async () => {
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

    let snapshot = "s1";
    let summaryDelayMs = 0;
    const summaryRequests: string[] = [];
    const pageRequests: { part: string; snapshot: string }[] = [];
    const bridge = {
        contextReport: (_agentId: string, request: { part: string; snapshot?: string; cursor?: unknown }) => {
            if (request.part === "summary") {
                const current = snapshot;
                summaryRequests.push(current);
                return new Promise((resolve) => setTimeout(() => resolve(summary(current)), summaryDelayMs));
            }
            if (typeof request.snapshot !== "string") throw new Error("A page requested no snapshot");
            pageRequests.push({ part: request.part, snapshot: request.snapshot });
            const cursor = request.cursor !== undefined;
            return new Promise((resolve) => setTimeout(() => resolve(page(request.part, request.snapshot!, cursor)), 10));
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
    const detailRows = (): number => container.querySelectorAll(".context-view-detail-row").length;
    const loading = (): boolean => (container.textContent ?? "").includes("Loading details.");

    const root = createRoot(container as unknown as HTMLElement);
    try {
        await publish(800, "working");
        await act(async () => root.render(<ContextView visible />));
        await settle(20);
        const skills = [...container.querySelectorAll("button.context-view-category")].find((button) => button.textContent?.includes("Skills"));
        if (skills === undefined) throw new Error("The Skills row did not render");
        await act(async () => { (skills as unknown as HTMLElement).click(); });
        await settle(20);
        expect(summaryRequests).toEqual(["s1"]);
        expect(detailRows()).toBe(40);
        expect(pageRequests).toEqual([{ part: "Skills", snapshot: "s1" }]);
        expect(container.textContent).toContain("skill-s1-0");

        summaryDelayMs = 30;
        snapshot = "s2";
        // Each update leaves the old summary and rows in place; none reads the host.
        for (const tokens of [900, 950, 1000, 1050]) {
            await publish(tokens, "working");
            expect(detailRows()).toBe(40);
            expect(loading()).toBe(false);
            expect(container.textContent).toContain("skill-s1-0");
        }
        expect(summaryRequests).toEqual(["s1"]);

        await publish(1100, "idle");
        expect(detailRows()).toBe(40);
        expect(loading()).toBe(false);
        await settle(100);
        await settle(50);
        expect(summaryRequests).toEqual(["s1", "s2"]);
        expect(pageRequests).toContainEqual({ part: "Skills", snapshot: "s2" });
        expect(detailRows()).toBe(40);
        expect(loading()).toBe(false);
        expect(container.textContent).toContain("skill-s2-0");

        for (let cycle = 0; cycle < 3; cycle += 1) {
            snapshot = `s${cycle + 3}`;
            await publish(1200 + cycle, "working");
            await publish(1300 + cycle, "idle");
            await settle(100);
            await settle(50);
            expect(detailRows()).toBe(40);
            expect(container.querySelectorAll(".context-view-detail").length).toBe(1);
            expect(loading()).toBe(false);
        }
        expect(summaryRequests.length).toBe(5);
        expect(pageRequests.length).toBe(5);

        // Collapsing releases the page; re-expanding reads only that page again.
        await act(async () => { (skills as unknown as HTMLElement).click(); });
        expect(detailRows()).toBe(0);
        await act(async () => { (skills as unknown as HTMLElement).click(); });
        await settle(20);
        expect(detailRows()).toBe(40);
        expect(container.querySelectorAll(".context-view-detail").length).toBe(1);
        expect(pageRequests.length).toBe(6);
    } finally {
        await act(async () => root.unmount());
        clearActiveSession("content");
        await window.happyDOM.close();
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("a section paged past its first page survives a background refresh and resets at turn end", async () => {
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

    let snapshot = "s1";
    const summaryRequests: string[] = [];
    const pageRequests: { readonly snapshot: string; readonly cursor: boolean }[] = [];
    const bridge = {
        contextReport: (_agentId: string, request: { part: string; snapshot?: string; cursor?: unknown }) => {
            if (request.part === "summary") {
                const current = snapshot;
                summaryRequests.push(current);
                return new Promise((resolve) => setTimeout(() => resolve(summary(current)), 0));
            }
            pageRequests.push({ snapshot: request.snapshot!, cursor: request.cursor !== undefined });
            return new Promise((resolve) => setTimeout(() => resolve(page(request.part, request.snapshot!, request.cursor !== undefined)), 5));
        },
    } as unknown as DesktopBridge;

    const measurement: ContextState = {
        tokens: 800,
        capacity: 10_000,
        estimated: true,
        components: [{ kind: "message", id: "message-1", source: "user", displayName: "message-1", estimatedTokens: 800 }],
    };
    const makeSession = (tokens: number, status: "idle" | "working"): ActiveSession => ({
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
        await act(async () => { publishActiveSession(makeSession(tokens, status)); });
    };
    const settle = async (ms = 0): Promise<void> => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
    };

    const root = createRoot(container as unknown as HTMLElement);
    try {
        await publish(800, "working");
        await act(async () => root.render(<ContextView visible />));
        await settle(20);
        const skills = [...container.querySelectorAll("button.context-view-category")].find((button) => button.textContent?.includes("Skills"));
        if (skills === undefined) throw new Error("The Skills row did not render");
        await act(async () => { (skills as unknown as HTMLElement).click(); });
        await settle(20);
        const next = container.querySelector("button.context-toggle");
        await act(async () => { (next as unknown as HTMLElement).click(); });
        await settle(20);
        expect(pageRequests).toEqual([{ snapshot: "s1", cursor: false }, { snapshot: "s1", cursor: true }]);
        expect(container.textContent).toContain("skill-s1-next-0");

        // A background refresh during the turn leaves the visible page alone.
        snapshot = "s2";
        await publish(850, "working");
        await settle(1_100);
        expect(summaryRequests).toEqual(["s1", "s2"]);
        expect(pageRequests).toEqual([{ snapshot: "s1", cursor: false }, { snapshot: "s1", cursor: true }]);
        expect(container.textContent).toContain("skill-s1-next-0");

        // The turn ending returns the section to the first page of the current snapshot.
        await publish(900, "idle");
        await settle(40);
        expect(pageRequests.at(-1)).toEqual({ snapshot: "s2", cursor: false });
        expect(container.textContent).toContain("skill-s2-0");
        expect(container.querySelectorAll(".context-view-detail-row").length).toBe(40);
    } finally {
        await act(async () => root.unmount());
        clearActiveSession("content");
        await window.happyDOM.close();
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("a summary read in flight does not drop a page reply for the same snapshot", async () => {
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

    const summaryRequests: string[] = [];
    const pageRequests: string[] = [];
    const bridge = {
        contextReport: (_agentId: string, request: { part: string; snapshot?: string; cursor?: unknown }) => {
            if (request.part === "summary") {
                summaryRequests.push("s1");
                return new Promise((resolve) => setTimeout(() => resolve(summary("s1")), 0));
            }
            pageRequests.push(request.snapshot!);
            return new Promise((resolve) => setTimeout(() => resolve(page(request.part, request.snapshot!, request.cursor !== undefined)), 50));
        },
    } as unknown as DesktopBridge;

    const measurement: ContextState = {
        tokens: 800,
        capacity: 10_000,
        estimated: true,
        components: [{ kind: "message", id: "message-1", source: "user", displayName: "message-1", estimatedTokens: 800 }],
    };
    const makeSession = (tokens: number, status: "idle" | "working"): ActiveSession => ({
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
        await act(async () => { publishActiveSession(makeSession(tokens, status)); });
    };
    const settle = async (ms = 0): Promise<void> => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
    };

    const root = createRoot(container as unknown as HTMLElement);
    try {
        await publish(800, "working");
        await act(async () => root.render(<ContextView visible />));
        await settle(20);
        expect(summaryRequests).toEqual(["s1"]);
        const skills = [...container.querySelectorAll("button.context-view-category")].find((button) => button.textContent?.includes("Skills"));
        if (skills === undefined) throw new Error("The Skills row did not render");
        await act(async () => { (skills as unknown as HTMLElement).click(); });
        await settle(5);
        expect(pageRequests).toEqual(["s1"]);

        // The turn ends while the page is still in flight; the summary returns the same snapshot.
        await publish(900, "idle");
        await settle(20);
        expect(summaryRequests).toEqual(["s1", "s1"]);

        await settle(80);
        expect(container.textContent).toContain("skill-s1-0");
        expect(container.querySelectorAll(".context-view-detail-row").length).toBe(40);
        expect(container.textContent).not.toContain("Loading details.");
        expect(pageRequests).toEqual(["s1"]);
    } finally {
        await act(async () => root.unmount());
        clearActiveSession("content");
        await window.happyDOM.close();
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
