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
import { DEFAULT_ARC_HOME_SETTINGS, type ArcHomeSettings } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import type { ArcAssessResult, DesktopBridge, DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import type { NotesPreviewResult, NotesSearchNote, NotesSearchRequest, NotesSearchResult } from "../../clients/ui/src/protocol/palette-sources.ts";
import { resetAssessmentForTests } from "../../clients/ui/src/pages/arc/home/use-assessment.ts";
import { SHORT_LIST_STEP } from "../../clients/ui/src/pages/arc/home/ShortList.tsx";
import { ViewEnvContext } from "../../clients/ui/src/views/env.tsx";
import { openArcStore, runArcOperation, type ArcOperationPorts } from "../../packages/arc/src/index.ts";
import { editorGlobals } from "./editor-dom.ts";
import { report, sources } from "./arc-home-fixtures.ts";
import { highPriorityTotal } from "../../clients/ui/src/pages/arc/home/use-home-data.ts";

interface HomeState {
    // Makes every home read fail, as a host that stopped answering would.
    failReads: boolean;
    assessor: { provider: string; model: string; contextWindow: number | null } | null;
    savedHome: ArcHomeSettings;
}

interface PageContext {
    readonly store: ReturnType<typeof openArcStore>;
    readonly window: Window;
    readonly calls: string[];
    readonly saved: ArcHomeSettings[];
    readonly assessments: Array<{ resolve(result: ArcAssessResult): void }>;
    readonly assessedWith: string[][];
    readonly searches: NotesSearchRequest[];
    readonly previews: string[];
    readonly countCalls: unknown[];
    readonly notes: NotesFake;
    readonly state: HomeState;
    render(): Promise<void>;
    settle(): Promise<void>;
}

// The notes the fake Notes answers with. Tests replace its methods to script an answer.
interface NotesFake {
    search(request: NotesSearchRequest): Promise<NotesSearchResult>;
    preview(id: string): Promise<NotesPreviewResult>;
}

const LIBRARY: readonly NotesSearchNote[] = [
    { id: "notes/alpha.md", title: "Alpha plan", snippet: "", path: "notes/alpha.md", updatedAt: 3 },
    { id: "notes/beta.md", title: "Beta review", snippet: "", path: "notes/beta.md", updatedAt: 2 },
    { id: "notes/gamma.md", title: "Gamma log", snippet: "", path: "notes/gamma.md", updatedAt: 1 },
];

function libraryNotes(query: string): NotesSearchNote[] {
    return LIBRARY.filter((note) => note.title.toLowerCase().includes(query.toLowerCase()));
}

function defaultNotes(): NotesFake {
    return {
        search: async (request) => ({ ok: true, notes: libraryNotes(request.query), nextOffset: undefined }),
        preview: async (id) => {
            const note = LIBRARY.find((item) => item.id === id);
            if (!note) return { ok: false, reason: "The note is gone." };
            return { ok: true, title: note.title, text: `Text of ${note.title}` };
        },
    };
}

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
    resetAssessmentForTests();
});

async function setup(options: { assessment?: boolean; withReport?: boolean; savedHome?: ArcHomeSettings; sourcesExtra?: Parameters<typeof sources>[0] } = {}): Promise<PageContext> {
    const dir = mkdtempSync(join(tmpdir(), "arc-home-page-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "crow", place: "ship" });
    if (options.withReport !== false) store.saveHealthReport(report({ sources: sources({ eventSequence: store.getEventTail().sequence, ...options.sourcesExtra }) }));
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "crow", place: "ship" }) };
    const state: HomeState = {
        failReads: false,
        assessor: { provider: "prov", model: "model-x", contextWindow: null },
        savedHome: options.savedHome ?? DEFAULT_ARC_HOME_SETTINGS,
    };
    const calls: string[] = [];
    const saved: ArcHomeSettings[] = [];
    const assessments: PageContext["assessments"] = [];
    const assessedWith: string[][] = [];
    const searches: NotesSearchRequest[] = [];
    const previews: string[] = [];
    const countCalls: unknown[] = [];
    const notes = defaultNotes();

    const arc = (async (name: string, params: unknown) => {
        calls.push(name);
        if (name === "count_tasks") countCalls.push(params);
        if (state.failReads && name === "get_health") {
            return { ok: false, code: "transport", message: "The host is not running." };
        }
        const result = runArcOperation(ports, name, params);
        if (name === "get_health") return { ok: true, result: { ...(result as object), assessor: state.assessor } };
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
    const bridge = {
        arc,
        getWindowShown: () => true,
        onEvent: (_listener: (event: DesktopEvent) => void) => () => {},
        loadArcHomeSettings: async () => state.savedHome,
        saveArcHomeSettings: (next: ArcHomeSettings) => {
            saved.push(next);
            state.savedHome = next;
        },
        assessArc: (noteIds: readonly string[]) => {
            assessedWith.push([...noteIds]);
            return new Promise<ArcAssessResult>((resolve) => assessments.push({ resolve }));
        },
        cancelArcAssessment: () => {},
        searchNotes: (request: NotesSearchRequest) => {
            searches.push(request);
            return notes.search(request);
        },
        previewNote: (id: string) => {
            previews.push(id);
            return notes.preview(id);
        },
    };
    Object.defineProperty(window, "veraDesktop", { value: bridge });
    const pristineRect = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "getBoundingClientRect");
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({}) });

    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    const source = createArcSource({ arc });
    const settle = async () => {
        for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    };
    const render = async () => {
        await act(async () => {
            root.render(<ViewEnvContext.Provider value={null}>
                <ArcSourcesProvider sources={{ arc: source, todos: source, savedFilters: source }}>
                    <ArcShellPage route={{ kind: "arcHome" }} homeAssessment={options.assessment ?? true} onOpenTask={() => {}} />
                </ArcSourcesProvider>
            </ViewEnvContext.Provider>);
        });
        await settle();
    };
    const done = async () => {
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
    cleanup = done;
    return { store, window, calls, countCalls, saved, assessments, assessedWith, searches, previews, notes, state, render, settle };
}

function count(calls: readonly string[], name: string): number {
    return calls.filter((call) => call === name).length;
}

function buttonByText(container: HTMLElement | Document, text: string): HTMLButtonElement {
    const found = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.trim() === text);
    if (!found) throw new Error(`No button "${text}"`);
    return found as HTMLButtonElement;
}

async function clickButton(ctx: PageContext, button: HTMLElement): Promise<void> {
    await act(async () => { button.click(); });
    await ctx.settle();
}

// Opens the dialog with `opener`, picks a priority for one task and applies it.
async function rateInTriage(ctx: PageContext, opener: HTMLElement, taskId: string, priority: number): Promise<void> {
    await clickButton(ctx, opener);
    const select = body(ctx).querySelector<HTMLSelectElement>(`select[aria-label="Priority for ${taskId}"]`);
    if (!select) throw new Error(`No priority select for ${taskId}`);
    await act(async () => {
        select.value = String(priority);
        select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await clickButton(ctx, buttonByText(body(ctx), "Apply selected"));
}

function body(ctx: PageContext): HTMLElement {
    return ctx.window.document.body as unknown as HTMLElement;
}

describe("home page", () => {
    test("@core a first read that fails shows an error and no sections", async () => {
        const ctx = await setup();
        ctx.state.failReads = true;
        await ctx.render();
        expect(body(ctx).textContent).toContain("Home could not be read.");
        expect(body(ctx).querySelectorAll(".arc-home-section").length).toBe(0);
    });

    test("@core sections appear after the first read, in the saved order", async () => {
        const ctx = await setup();
        await ctx.render();
        const titles = Array.from(body(ctx).querySelectorAll(".arc-home-section-title")).map((node) => node.textContent);
        expect(titles).toEqual(["Things to do", "Dependencies", "Suggested next", "Priorities"]);
    });

    test("the priority bar legend counts every priority and tasks without one", async () => {
        const ctx = await setup();
        ctx.store.createTask({ title: "One", priority: 1 });
        ctx.store.createTask({ title: "Three", priority: 3 });
        ctx.store.createTask({ title: "Bare" });
        await ctx.render();
        const legend = Array.from(body(ctx).querySelectorAll(".arc-home-priority-legend li")).map((node) => node.textContent);
        expect(legend).toEqual(["P11", "P20", "P31", "P40", "P50", "Not rated1"]);
        expect(body(ctx).querySelector(".arc-home-chips")).toBeNull();
        expect(body(ctx).textContent).toContain("Triage 1 task");
    });

    test("a report older than the newest task is marked stale after the next read", async () => {
        const ctx = await setup();
        await ctx.render();
        expect(body(ctx).textContent).not.toContain("Reassess to update");
        ctx.store.createTask({ title: "Later" });
        await act(async () => { buttonByText(body(ctx), "Assess").click(); });
        await ctx.settle();
        await act(async () => { ctx.assessments[0]!.resolve({ ok: true, message: "" } as ArcAssessResult); });
        await ctx.settle();
        expect(body(ctx).textContent).toContain("Reassess to update");
    });

    test("@core reading Home never lists tasks", async () => {
        const ctx = await setup();
        ctx.store.createTask({ title: "One", priority: 1 });
        await ctx.render();
        expect(count(ctx.calls, "count_tasks")).toBeGreaterThan(0);
        expect(ctx.calls).not.toContain("list_tasks");
    });

    test("Assess is disabled until a default model is set", async () => {
        const ctx = await setup();
        ctx.state.assessor = null;
        await ctx.render();
        expect(buttonByText(body(ctx), "Assess").disabled).toBe(true);
        expect(body(ctx).textContent).toContain("No default model is set.");
    });

    test("a keyboard move saves the new order by section name", async () => {
        const ctx = await setup();
        await ctx.render();
        const grip = body(ctx).querySelector<HTMLButtonElement>('[data-grip="warnings"]');
        if (!grip) throw new Error("No grip for warnings");
        await act(async () => {
            grip.dispatchEvent(new ctx.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        });
        await ctx.settle();
        expect(ctx.saved.at(-1)?.order).toEqual(["dependencies", "warnings", "suggested", "priorities"]);
    });

    test("Reset order moves focus to the first section", async () => {
        const order = ["dependencies", "warnings", "suggested", "priorities"] as const;
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, order } });
        await ctx.render();
        const reset = buttonByText(body(ctx), "Reset order");
        reset.focus();
        await act(async () => { reset.click(); });
        await ctx.settle();
        expect(ctx.saved.at(-1)?.order).toEqual(DEFAULT_ARC_HOME_SETTINGS.order);
        expect(ctx.window.document.activeElement?.getAttribute("data-grip")).toBe("warnings");
    });

    test("a section toggles open and closed and keeps its body in the page", async () => {
        const ctx = await setup();
        await ctx.render();
        const toggle = body(ctx).querySelector<HTMLButtonElement>('[data-section="dependencies"] .arc-home-toggle');
        if (!toggle) throw new Error("No toggle for dependencies");
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        await act(async () => { toggle.click(); });
        await ctx.settle();
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
        expect(ctx.saved.at(-1)?.open).toContain("dependencies");
    });

    test("a finished run reads Home again and shows its failure", async () => {
        const ctx = await setup();
        await ctx.render();
        const readsBefore = count(ctx.calls, "get_health");
        await act(async () => { buttonByText(body(ctx), "Assess").click(); });
        await ctx.settle();
        await act(async () => { ctx.assessments[0]!.resolve({ ok: false, message: "The model did not answer." }); });
        await ctx.settle();
        expect(count(ctx.calls, "get_health")).toBeGreaterThan(readsBefore);
        expect(body(ctx).textContent).toContain("The model did not answer.");
    });

    test("a cancelled run says so without an error", async () => {
        const ctx = await setup();
        await ctx.render();
        await act(async () => { buttonByText(body(ctx), "Assess").click(); });
        await act(async () => { buttonByText(body(ctx), "Cancel").click(); });
        await act(async () => { ctx.assessments[0]!.resolve({ ok: false, message: "Assessment cancelled." }); });
        await ctx.settle();
        const lines = (role: string) => Array.from(body(ctx).querySelectorAll(`.arc-home-card [role="${role}"]`)).map((node) => node.textContent);
        expect(lines("alert")).toEqual([]);
        expect(lines("status")).toEqual(["Assessment cancelled."]);
        await act(async () => { buttonByText(body(ctx), "Assess").click(); });
        expect(lines("status")).toEqual([]);
    });

    test("a failed read after a good one keeps the last values and says so", async () => {
        const ctx = await setup();
        await ctx.render();
        ctx.state.failReads = true;
        await act(async () => { buttonByText(body(ctx), "Assess").click(); });
        await ctx.settle();
        await act(async () => { ctx.assessments[0]!.resolve({ ok: true, message: "" } as ArcAssessResult); });
        await ctx.settle();
        expect(body(ctx).textContent).toContain("Home could not be read. The last values are shown.");
        expect(body(ctx).querySelectorAll(".arc-home-section").length).toBe(4);
    });

    test("a chosen note's title replaces its id in an assessment failure", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes: [{ id: "notes/alpha.md", title: "Alpha plan" }] } });
        await ctx.render();
        await clickButton(ctx, buttonByText(body(ctx), "Assess"));
        await act(async () => { ctx.assessments[0]!.resolve({ ok: false, message: "notes/alpha.md could not be read: removed" }); });
        await ctx.settle();
        const alert = body(ctx).querySelector(".arc-home-card [role=alert]")?.textContent ?? "";
        expect(alert).toBe("Alpha plan could not be read: removed");
    });

    test("@core Triage works before the first assessment and shows its result on the card", async () => {
        const ctx = await setup({ withReport: false });
        const task = ctx.store.createTask({ title: "Bare", body: "" });
        await ctx.render();
        await rateInTriage(ctx, buttonByText(body(ctx), "Triage 1 task"), task.shortId, 4);
        expect(ctx.store.getTask(task.shortId)?.priority).toBe(4);
        expect(body(ctx).querySelector(".arc-home-card")?.textContent).toContain("Rated 1 task.");
    });

    test("Triage opened from Priorities shows its result in that section and not on the card", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, open: ["priorities"] } });
        const task = ctx.store.createTask({ title: "Bare", body: "" });
        await ctx.render();
        await rateInTriage(ctx, buttonByText(body(ctx), "1 untriaged"), task.shortId, 5);
        expect(body(ctx).querySelector('[data-section="priorities"]')?.textContent).toContain("Rated 1 task.");
        expect(body(ctx).querySelector(".arc-home-card")?.textContent).not.toContain("Rated 1 task.");
    });

    test("a running assessment is announced and the line empties when it ends", async () => {
        const ctx = await setup();
        await ctx.render();
        const announced = () => body(ctx).querySelector('.arc-home-health [role="status"]')?.textContent;
        expect(announced()).toBe("");
        await clickButton(ctx, buttonByText(body(ctx), "Assess"));
        expect(announced()).toBe("Assessment running.");
        await act(async () => { ctx.assessments[0]!.resolve({ ok: true, message: "" } as ArcAssessResult); });
        await ctx.settle();
        expect(announced()).toBe("");
    });

    test("Configure keeps its place and count while a run goes, and Cancel follows Assess", async () => {
        const notes = [{ id: "notes/alpha.md", title: "Alpha plan" }, { id: "notes/beta.md", title: "Beta review" }];
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes } });
        await ctx.render();
        await clickButton(ctx, buttonByText(body(ctx), "Assess"));
        const buttons = Array.from(body(ctx).querySelector(".arc-home-actions")?.querySelectorAll("button") ?? []);
        expect(buttons.map((button) => button.textContent?.trim())).toEqual(["Configure2", "Assessing...", "Cancel"]);
        expect(buttons[1]!.disabled).toBe(true);
        await act(async () => { ctx.assessments[0]!.resolve({ ok: true, message: "" } as ArcAssessResult); });
        await ctx.settle();
    });

    test("the health card names what the assessment left out, in one muted line", async () => {
        const ctx = await setup({ sourcesExtra: { omitted: { openTasks: 2, finishedTasks: 0, bodies: 0, shortenedBodies: 0, shortenedNotes: [], omittedNotes: [] } } });
        await ctx.render();
        const card = body(ctx).querySelector(".arc-home-card");
        const lines = Array.from(card?.querySelectorAll("p.arc-home-muted") ?? []).map((node) => node.textContent);
        expect(lines).toContain("2 open tasks left out.");
    });

    test("the health card has no empty line when nothing was left out", async () => {
        const ctx = await setup();
        await ctx.render();
        const card = body(ctx).querySelector(".arc-home-card");
        expect(card?.textContent).not.toContain("left out");
        const empty = Array.from(card?.querySelectorAll("p.arc-home-muted") ?? []).filter((node) => node.textContent?.trim() === "");
        expect(empty.length).toBe(0);
    });

    test("a stale card says Reassess to update and has no Sources link", async () => {
        const ctx = await setup();
        ctx.store.createTask({ title: "Newer than the report" });
        await ctx.render();
        const card = body(ctx).querySelector(".arc-home-card")?.textContent ?? "";
        expect(card).toContain("Reassess to update");
        expect(card).not.toContain("Sources");
        const buttonLabels = Array.from(body(ctx).querySelectorAll("button")).map((button) => button.textContent?.trim());
        expect(buttonLabels).not.toContain("Sources");
    });

    test("the high-priority numbers come from valid count options for open, draft and in-progress tasks", async () => {
        const ctx = await setup();
        await ctx.render();
        expect(ctx.countCalls).toContainEqual({ options: { openOnly: true }, groupBy: "priority" });
        expect(ctx.countCalls).toContainEqual({ options: { openOnly: true, maxPriority: 2, status: "draft" }, groupBy: "priority" });
        expect(ctx.countCalls).toContainEqual({ options: { openOnly: true, maxPriority: 2, status: "in_progress" }, groupBy: "priority" });
    });
});

function recordedHome(open: ArcHomeSettings["open"] = ["dependencies", "priorities"]): Promise<PageContext> {
    return setup({ assessment: false, savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, open } });
}

// Three tasks in a row: each waits on the one before it.
function createChain(ctx: PageContext): void {
    const [first, second, third] = ["Lay the keel", "Raise the mast", "Hoist the sail"].map((title) => ctx.store.createTask({ title, priority: 2 }));
    ctx.store.addDependency(second!.id, first!.id);
    ctx.store.addDependency(third!.id, second!.id);
}

function sectionTitles(ctx: PageContext): (string | null)[] {
    return Array.from(body(ctx).querySelectorAll(".arc-home-section-title")).map((node) => node.textContent);
}

async function readAgain(ctx: PageContext): Promise<void> {
    await act(async () => { ctx.window.document.dispatchEvent(new ctx.window.Event("arc-record-closed")); });
    await ctx.settle();
}

describe("home page without the assessment", () => {
    test("@core shows the open tasks, dependencies and priorities, and nothing from a saved report", async () => {
        const ctx = await recordedHome();
        createChain(ctx);
        await ctx.render();
        expect(sectionTitles(ctx)).toEqual(["Dependencies", "Priorities"]);
        const text = body(ctx).textContent!;
        expect(text).toContain("Open tasks");
        for (const hidden of ["Assess", "Configure", "Things to do", "Suggested next", "ossible dependencies", "Reassess"]) {
            expect(text).not.toContain(hidden);
        }
        expect(ctx.assessments).toHaveLength(0);
    });

    test("@core lists the recorded chain with its tasks in work order", async () => {
        const ctx = await recordedHome();
        createChain(ctx);
        await ctx.render();
        const steps = Array.from(body(ctx).querySelectorAll(".arc-home-step-title")).map((node) => node.textContent);
        expect(steps).toEqual(["Lay the keel", "Raise the mast", "Hoist the sail"]);
    });

    test("says so when no open task has two waiting behind it", async () => {
        const ctx = await recordedHome();
        await ctx.render();
        expect(body(ctx).textContent).toContain("No open task has two or more tasks waiting behind it.");
    });

    test("@core reads the open tasks again only after Arc has changed", async () => {
        const ctx = await recordedHome();
        createChain(ctx);
        await ctx.render();
        const reads = count(ctx.calls, "get_event_tail");
        expect(count(ctx.calls, "list_task_details")).toBe(1);
        await readAgain(ctx);
        expect(count(ctx.calls, "get_event_tail")).toBe(reads + 1);
        expect(count(ctx.calls, "list_task_details")).toBe(1);
        ctx.store.createTask({ title: "Swab the deck" });
        await readAgain(ctx);
        expect(count(ctx.calls, "list_task_details")).toBe(2);
    });

    test("Triage rates a task and shows its result on the card", async () => {
        const ctx = await recordedHome();
        const task = ctx.store.createTask({ title: "Bare" });
        await ctx.render();
        await rateInTriage(ctx, buttonByText(body(ctx), "Triage 1 task"), task.shortId, 4);
        expect(ctx.store.getTask(task.id)!.priority).toBe(4);
        expect(body(ctx).querySelector(".arc-home-card [role=status]")?.textContent).toBeTruthy();
    });

    test("Triage opens with the focus on the first task's priority", async () => {
        const ctx = await recordedHome();
        const task = ctx.store.createTask({ title: "Bare" });
        await ctx.render();
        await clickButton(ctx, buttonByText(body(ctx), "Triage 1 task"));
        expect(document.activeElement?.getAttribute("aria-label")).toBe(`Priority for ${task.shortId}`);
    });

    test("the last Show more button gives its focus to the first row it revealed", async () => {
        const ctx = await recordedHome();
        for (let index = 0; index < SHORT_LIST_STEP + 2; index++) createChain(ctx);
        await ctx.render();
        await clickButton(ctx, buttonByText(body(ctx), "Show 2 more"));
        const rows = Array.from(body(ctx).querySelectorAll(".arc-home-chain-toggle"));
        expect(rows).toHaveLength(SHORT_LIST_STEP + 2);
        expect(document.activeElement).toBe(rows[SHORT_LIST_STEP]!);
    });

    test("a later read that fails keeps the last values and says so", async () => {
        const ctx = await recordedHome();
        createChain(ctx);
        await ctx.render();
        ctx.state.failReads = true;
        await readAgain(ctx);
        expect(body(ctx).textContent).toContain("Home could not be read. The last values are shown.");
        expect(sectionTitles(ctx)).toEqual(["Dependencies", "Priorities"]);
    });

    test("Reset order ignores the sections that are not shown", async () => {
        const hiddenMoved = await setup({ assessment: false, savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, order: ["suggested", "warnings", "dependencies", "priorities"] } });
        await hiddenMoved.render();
        expect(body(hiddenMoved).textContent).not.toContain("Reset order");
        await cleanup?.();
        const shownMoved = await setup({ assessment: false, savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, order: ["priorities", "warnings", "dependencies", "suggested"] } });
        await shownMoved.render();
        await clickButton(shownMoved, buttonByText(body(shownMoved), "Reset order"));
        expect(sectionTitles(shownMoved)).toEqual(["Dependencies", "Priorities"]);
        expect(body(shownMoved).textContent).not.toContain("Reset order");
    });
});

describe("high priority counts", () => {
    test("adds the P1 and P2 groups and leaves out P0", () => {
        const groups = [{ key: 0, count: 4 }, { key: 1, count: 2 }, { key: 2, count: 3 }];
        expect(highPriorityTotal(groups)).toBe(5);
    });
});
