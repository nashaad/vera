import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { ArcShellPage } from "../../clients/ui/src/pages/arc/ArcShellPage.tsx";
import { createArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import { ARC_HOME_SECTIONS, DEFAULT_ARC_HOME_SETTINGS, type ArcHomeSettings } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import type { ArcAssessResult, DesktopBridge, DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { resetAssessmentForTests } from "../../clients/ui/src/pages/arc/home/use-assessment.ts";
import { ViewEnvContext } from "../../clients/ui/src/views/env.tsx";
import type { HealthReport } from "../../packages/arc/src/health/report-types.ts";
import { openArcStore, runArcOperation, type ArcOperationPorts } from "../../packages/arc/src/index.ts";
import { editorGlobals } from "./editor-dom.ts";
import { report, sources, warning } from "./arc-home-fixtures.ts";

interface PaneContext {
    readonly window: Window;
    readonly store: ReturnType<typeof openArcStore>;
    readonly saved: ArcHomeSettings[];
    readonly centerOpens: string[];
    readonly previews: string[];
    // The answer the shell gives to a preview; false stands for a pane that cannot show the task.
    previewAnswer: boolean;
    // The task the shell says is in the preview tab.
    shown: string | undefined;
    render(): Promise<void>;
}

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
    resetAssessmentForTests();
});

// `titles` become open tasks ship-1, ship-2 and so on, for reports that name real tasks.
async function setup(savedHome: ArcHomeSettings = DEFAULT_ARC_HOME_SETTINGS, extra: Partial<HealthReport> = {}, titles: readonly string[] = []): Promise<PaneContext> {
    const dir = mkdtempSync(join(tmpdir(), "arc-home-pane-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "crow", place: "ship" });
    for (const title of titles) store.createTask({ title, body: "" });
    store.saveHealthReport(report({ warnings: [warning("w1")], sources: sources({ eventSequence: store.getEventTail().sequence }), ...extra }));
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "crow", place: "ship" }) };
    const arc = (async (name: string, params: unknown) => {
        const result = runArcOperation(ports, name, params);
        if (name === "get_health") return { ok: true, result: { ...(result as object), assessor: null } };
        return { ok: true, result };
    }) as DesktopBridge["arc"];

    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        ...editorGlobals(window), window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
        KeyboardEvent: window.KeyboardEvent, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        getComputedStyle: window.getComputedStyle.bind(window),
        IntersectionObserver: undefined, ResizeObserver: undefined,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const saved: ArcHomeSettings[] = [];
    let homeSettings = savedHome;
    const bridge = {
        arc,
        getWindowShown: () => true,
        onEvent: (_listener: (event: DesktopEvent) => void) => () => {},
        loadArcHomeSettings: async () => homeSettings,
        saveArcHomeSettings: (next: ArcHomeSettings) => {
            saved.push(next);
            homeSettings = next;
        },
        assessArc: (_noteIds: readonly string[]) => new Promise<ArcAssessResult>(() => {}),
        cancelArcAssessment: () => {},
    };
    Object.defineProperty(window, "veraDesktop", { value: bridge });
    const pristineRect = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "getBoundingClientRect");
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({}) });

    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    const source = createArcSource({ arc });
    const centerOpens: string[] = [];
    const previews: string[] = [];
    const ctx: PaneContext = {
        window, store, saved, centerOpens, previews, previewAnswer: true, shown: undefined,
        render: async () => {
            await act(async () => {
                root.render(<ViewEnvContext.Provider value={null}>
                    <ArcSourcesProvider sources={{ arc: source, todos: source, savedFilters: source }}>
                        <ArcShellPage route={{ kind: "arcHome" }} homeAssessment
                            onOpenTask={(id) => centerOpens.push(id)}
                            taskPreview={{
                                shown: ctx.shown,
                                open: (id) => {
                                    previews.push(id);
                                    return ctx.previewAnswer;
                                },
                            }} />
                    </ArcSourcesProvider>
                </ViewEnvContext.Provider>);
            });
            for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
        },
    };
    cleanup = async () => {
        await act(async () => { root.unmount(); });
        if (pristineRect === undefined) Reflect.deleteProperty(window.HTMLElement.prototype, "getBoundingClientRect");
        else Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", pristineRect);
        await window.happyDOM.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    };
    return ctx;
}

function taskLink(ctx: PaneContext, id: string): HTMLButtonElement {
    const found = Array.from(ctx.window.document.querySelectorAll<HTMLElement>(".arc-home-id, .arc-home-step-id")).find((button) => button.textContent === id);
    if (!found) throw new Error(`No task link ${id}`);
    return found;
}

function paneSwitch(ctx: PaneContext): HTMLButtonElement {
    const found = ctx.window.document.querySelector<HTMLButtonElement>('button[role="switch"]');
    if (!found) throw new Error("No right-pane switch");
    return found;
}

function suggestionsOnTheRight(): Promise<PaneContext> {
    return setup({ ...DEFAULT_ARC_HOME_SETTINGS, open: ["suggested"], openInRightPane: true }, {
        suggestions: [
            { taskId: "ship-1", title: "First pick", reason: "Ready now." },
            { taskId: "ship-2", title: "Second pick", reason: "Next after it." },
        ],
    }, ["First pick", "Second pick"]);
}

function suggestionTitle(ctx: PaneContext): HTMLButtonElement {
    const found = ctx.window.document.querySelector<HTMLButtonElement>(".arc-home-title-link");
    if (!found) throw new Error("No suggestion title");
    return found;
}

describe("arc home opens tasks in the right pane", () => {
    test("with the switch off a task link opens in the center and no preview is asked", async () => {
        const ctx = await setup({ ...DEFAULT_ARC_HOME_SETTINGS, openInRightPane: false });
        await ctx.render();
        expect(paneSwitch(ctx).getAttribute("aria-checked")).toBe("false");
        await act(async () => { taskLink(ctx, "mbp-1").click(); });
        expect(ctx.centerOpens).toEqual(["mbp-1"]);
        expect(ctx.previews).toEqual([]);
    });

    test("the switch saves its choice and a task link then previews", async () => {
        const ctx = await setup({ ...DEFAULT_ARC_HOME_SETTINGS, openInRightPane: false });
        await ctx.render();
        await act(async () => { paneSwitch(ctx).click(); });
        expect(ctx.saved.at(-1)?.openInRightPane).toBe(true);
        expect(paneSwitch(ctx).getAttribute("aria-checked")).toBe("true");
        await act(async () => { taskLink(ctx, "mbp-1").click(); });
        expect(ctx.previews).toEqual(["mbp-1"]);
        expect(ctx.centerOpens).toEqual([]);
    });

    test("the default settings start with the switch on and a task link previews", async () => {
        const ctx = await setup();
        await ctx.render();
        expect(paneSwitch(ctx).getAttribute("aria-checked")).toBe("true");
        await act(async () => { taskLink(ctx, "mbp-1").click(); });
        expect(ctx.previews).toEqual(["mbp-1"]);
        expect(ctx.centerOpens).toEqual([]);
    });

    test("a saved on switch is read back when Home opens", async () => {
        const ctx = await setup({ ...DEFAULT_ARC_HOME_SETTINGS, openInRightPane: true });
        await ctx.render();
        expect(paneSwitch(ctx).getAttribute("aria-checked")).toBe("true");
    });

    test("dependency steps follow the switch too", async () => {
        const ctx = await setup({ ...DEFAULT_ARC_HOME_SETTINGS, open: ARC_HOME_SECTIONS, openInRightPane: true }, {
            chains: [{ tasks: ["mbp-2", "mbp-3"], others: [], waiting: 1 }],
        });
        await ctx.render();
        for (const id of ["mbp-1", "mbp-2"]) {
            await act(async () => { taskLink(ctx, id).click(); });
        }
        expect(ctx.previews).toEqual(["mbp-1", "mbp-2"]);
        expect(ctx.centerOpens).toEqual([]);
    });

    test("when the right pane cannot show the task it opens in the center", async () => {
        const ctx = await setup({ ...DEFAULT_ARC_HOME_SETTINGS, openInRightPane: true });
        ctx.previewAnswer = false;
        await ctx.render();
        await act(async () => { taskLink(ctx, "mbp-1").click(); });
        expect(ctx.previews).toEqual(["mbp-1"]);
        expect(ctx.centerOpens).toEqual(["mbp-1"]);
    });

    test("focus lost with the closed preview returns to the link that opened it", async () => {
        const ctx = await setup({ ...DEFAULT_ARC_HOME_SETTINGS, openInRightPane: true });
        await ctx.render();
        const link = taskLink(ctx, "mbp-1");
        link.focus();
        await act(async () => { link.click(); });
        ctx.shown = "mbp-1";
        await ctx.render();
        link.blur();
        await ctx.render();
        expect(ctx.window.document.activeElement).toBe(ctx.window.document.body);
        ctx.shown = undefined;
        await ctx.render();
        expect(ctx.window.document.activeElement).toBe(link);
    });

    test("focus stays where it is when the preview closes while something else holds it", async () => {
        const ctx = await setup({ ...DEFAULT_ARC_HOME_SETTINGS, openInRightPane: true });
        await ctx.render();
        const link = taskLink(ctx, "mbp-1");
        link.focus();
        await act(async () => { link.click(); });
        ctx.shown = "mbp-1";
        await ctx.render();
        paneSwitch(ctx).focus();
        ctx.shown = undefined;
        await ctx.render();
        expect(ctx.window.document.activeElement).toBe(paneSwitch(ctx));
    });

    test("a suggestion's title and id open its task on the right", async () => {
        const ctx = await suggestionsOnTheRight();
        await ctx.render();
        await act(async () => { suggestionTitle(ctx).click(); });
        await act(async () => { taskLink(ctx, "ship-1").click(); });
        expect(ctx.previews).toEqual(["ship-1", "ship-1"]);
        expect(ctx.centerOpens).toEqual([]);
    });

    test("setting a suggestion aside shows the next one and moves focus to its title", async () => {
        const ctx = await suggestionsOnTheRight();
        await ctx.render();
        const notNow = Array.from(ctx.window.document.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === "Not now")!;
        await act(async () => { notNow.click(); });
        const confirm = Array.from(ctx.window.document.querySelectorAll<HTMLButtonElement>(".session-button-primary")).find((button) => button.textContent?.trim() === "Hide")!;
        await act(async () => { confirm.click(); });
        await ctx.render();
        expect(suggestionTitle(ctx).textContent).toBe("Second pick");
        expect(ctx.window.document.activeElement).toBe(suggestionTitle(ctx));
    });

    test("the switch sits in the frame row and is named by its visible label", async () => {
        const ctx = await setup();
        await ctx.render();
        expect(paneSwitch(ctx).closest(".arc-frame-end")).not.toBeNull();
        expect(paneSwitch(ctx).textContent).toBe("Open tasks in right pane");
    });
});
