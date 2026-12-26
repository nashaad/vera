import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { parseArcReply } from "../../clients/desktop/src/arc-ipc.ts";
import { ArcShellPage } from "../../clients/ui/src/pages/arc/ArcShellPage.tsx";
import { createArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import { DEFAULT_ARC_HOME_SETTINGS } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import type { ArcAssessResult, DesktopArcOperation, DesktopBridge, DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { resetAssessmentForTests } from "../../clients/ui/src/pages/arc/home/use-assessment.ts";
import { ViewEnvContext } from "../../clients/ui/src/views/env.tsx";
import type { HealthMark, HealthReport, LaterTask, UnratedTask } from "../../packages/arc/src/health/report-types.ts";
import { openArcStore, runArcOperation, type ArcOperationPorts } from "../../packages/arc/src/index.ts";
import { editorGlobals } from "./editor-dom.ts";
import { report, snooze, warning } from "./arc-home-fixtures.ts";

interface Reply { ok: boolean; code?: string; message?: string; result?: unknown }

interface Fake {
    report: HealthReport;
    marks: HealthMark[];
    unrated: UnratedTask[];
    titles: Map<string, string>;
    // Suggested tasks that someone can still start.
    available: string[];
    waiting: Map<string, string[]>;
    // Decides the answer to an update_task for one task.
    answerUpdate: (taskId: string) => Reply | Promise<Reply>;
    // Runs first for each set_health_mark. A reply here replaces the store's answer.
    answerMark?: () => Promise<Reply | null> | Reply | null;
    calls: Array<{ name: string; params: unknown }>;
}

interface Harness {
    readonly fake: Fake;
    readonly window: Window;
    readonly container: HTMLElement;
    readonly body: HTMLElement;
    render(): Promise<void>;
    // Mounts the page again, so Home reads the store as a fresh visit does.
    remount(): Promise<void>;
    settle(): Promise<void>;
    close(): Promise<void>;
    // Rates every task seeded as untriaged, as a rating made outside this page would.
    rateElsewhere(priority: number): void;
}

let closers: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const close of closers.reverse()) await close();
    closers = [];
    resetAssessmentForTests();
});

function updateCalls(fake: Fake): Array<{ ref: string; priority: number; expectedPriority: number }> {
    return fake.calls
        .filter((call) => call.name === "update_task")
        .map((call) => {
            const params = call.params as { ref: string; patch: { priority: number }; options: { expectedPriority: number } };
            return { ref: params.ref, priority: params.patch.priority, expectedPriority: params.options.expectedPriority };
        });
}

function health(fake: Fake) {
    const later: LaterTask[] = fake.marks
        .filter((mark) => mark.kind === "task")
        .map((mark) => ({
            taskId: mark.key,
            title: fake.titles.get(mark.key) ?? mark.key,
            until: mark.until,
            waiting: fake.waiting.get(mark.key) ?? [],
            moreWaiting: 0,
        }));
    return { report: fake.report, marks: fake.marks, later, unrated: fake.unrated, titles: [], available: fake.available };
}

async function setup(fakeOverrides: Partial<Fake> = {}, untriaged = 0): Promise<Harness> {
    const dir = mkdtempSync(join(tmpdir(), "arc-home-marks-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "crow", place: "ship" });
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "crow", place: "ship" }) };
    // The page counts untriaged tasks from the store, so the seeded tasks are real store rows.
    const seeded = Array.from({ length: untriaged }, (_, index) => {
        const task = runArcOperation(ports, "create_task", { input: { title: `Untriaged ${index}` } }) as { id: string };
        return task.id;
    });
    const fake: Fake = {
        report: report(),
        marks: [],
        unrated: [],
        titles: new Map(),
        available: [],
        waiting: new Map(),
        answerUpdate: () => ({ ok: true, result: {} }),
        calls: [],
        ...fakeOverrides,
    };
    const answer = async (name: DesktopArcOperation, params: unknown) => {
        fake.calls.push({ name, params });
        if (name === "get_health") return { ok: true, result: { ...health(fake), assessor: { provider: "prov", model: "model-x", contextWindow: null } } };
        if (name === "set_health_mark") {
            const override = await fake.answerMark?.();
            if (override) return override;
            const input = (params as { input: HealthMark & { until: string | null } }).input;
            fake.marks = [...fake.marks.filter((mark) => !(mark.kind === input.kind && mark.key === input.key)), { ...input, createdAt: "2026-12-20T12:00:00Z" }];
            return { ok: true, result: fake.marks[fake.marks.length - 1] };
        }
        if (name === "clear_health_mark") {
            const input = params as { kind: string; key: string };
            fake.marks = fake.marks.filter((mark) => !(mark.kind === input.kind && mark.key === input.key));
            return { ok: true, result: null };
        }
        if (name === "update_task") {
            const ref = (params as { ref: string }).ref;
            const answer = await fake.answerUpdate(ref);
            if (answer.ok) fake.unrated = fake.unrated.filter((item) => item.taskId !== ref);
            return answer;
        }
        return { ok: true, result: runArcOperation(ports, name, params as never) };
    };
    // Replies pass the desktop's own check, so an answer it refuses fails here too.
    const arc = (async (name: DesktopArcOperation, params: unknown) => parseArcReply(name, await answer(name, params))) as DesktopBridge["arc"];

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
        loadArcHomeSettings: async () => DEFAULT_ARC_HOME_SETTINGS,
        saveArcHomeSettings: () => {},
        assessArc: () => new Promise<ArcAssessResult>(() => {}),
        cancelArcAssessment: () => {},
        searchNotes: async () => ({ ok: true, notes: [], total: 0 }),
        previewNote: async () => ({ ok: false, message: "Not used." }),
    };
    Object.defineProperty(window, "veraDesktop", { value: bridge });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    const source = createArcSource({ arc });
    const settle = async () => {
        for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    };
    let generation = 0;
    const render = async () => {
        await act(async () => {
            root.render(<ViewEnvContext.Provider value={null}>
                <ArcSourcesProvider sources={{ arc: source, todos: source, savedFilters: source }}>
                    <ArcShellPage key={generation} route={{ kind: "arcHome" }} homeAssessment onOpenTask={() => {}} />
                </ArcSourcesProvider>
            </ViewEnvContext.Provider>);
        });
        await settle();
    };
    const close = async () => {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    };
    closers.push(close);
    await render();
    return {
        fake,
        window,
        container,
        body: window.document.body as unknown as HTMLElement,
        render,
        remount: async () => {
            generation += 1;
            await render();
        },
        settle,
        close,
        rateElsewhere: (priority) => {
            for (const id of seeded) runArcOperation(ports, "update_task", { ref: id, patch: { priority }, options: { expectedPriority: 0 } });
        },
    };
}

function buttons(root: HTMLElement, text: string): HTMLButtonElement[] {
    return Array.from(root.querySelectorAll("button")).filter((button) => button.textContent?.trim() === text) as HTMLButtonElement[];
}

function buttonNamed(root: HTMLElement, label: string): HTMLButtonElement {
    const found = Array.from(root.querySelectorAll("button")).find((button) => button.getAttribute("aria-label") === label);
    if (!found) throw new Error(`No button named "${label}"`);
    return found as HTMLButtonElement;
}

async function click(harness: Harness, element: Element) {
    await act(async () => { (element as HTMLElement).click(); });
    await harness.settle();
}

// The Return choice of the snooze dialog, then its Later button.
async function snoozeWith(harness: Harness, title: string, choice: "tomorrow" | "week" | "restore") {
    await click(harness, buttonNamed(harness.body, `Later: ${title}`));
    await chooseReturn(harness, choice);
    await click(harness, laterConfirm(harness));
}

function laterConfirm(harness: Harness): HTMLButtonElement {
    const found = Array.from(harness.body.querySelectorAll<HTMLButtonElement>(".session-button-primary")).find((button) => button.textContent?.trim() === "Hide");
    if (!found) throw new Error("No Hide confirm button");
    return found;
}

// Opens the "N hidden" line at the bottom of Home, if it is closed.
async function openHidden(harness: Harness) {
    const toggle = harness.body.querySelector<HTMLButtonElement>(".arc-home-hidden-toggle");
    if (toggle?.getAttribute("aria-expanded") === "false") await click(harness, toggle);
}

async function chooseReturn(harness: Harness, choice: string) {
    const select = harness.body.querySelector<HTMLSelectElement>('select[aria-label="Return"]');
    if (!select) throw new Error("No Return choice");
    await act(async () => {
        select.value = choice;
        select.dispatchEvent(new harness.window.Event("change", { bubbles: true }));
    });
}

function rowsIn(harness: Harness, list: string): HTMLElement[] {
    return Array.from(harness.body.querySelectorAll<HTMLElement>(`[data-row-list="${list}"]`));
}

// The summary's triage button reads "Triage N tasks" while untriaged tasks exist.
function triageButtons(harness: Harness): HTMLButtonElement[] {
    return Array.from(harness.body.querySelectorAll("button"))
        .filter((button) => button.textContent?.trim().startsWith("Triage ") ?? false) as HTMLButtonElement[];
}

// Sections other than Warnings start collapsed, so their controls are not rendered until opened.
async function openSection(harness: Harness, title: string) {
    const toggle = Array.from(harness.body.querySelectorAll<HTMLButtonElement>(".arc-home-toggle"))
        .find((button) => button.textContent?.includes(title));
    if (toggle === undefined) throw new Error(`No section named "${title}"`);
    if (toggle.getAttribute("aria-expanded") === "true") return;
    await click(harness, toggle);
}

async function openTriage(harness: Harness) {
    const [button] = triageButtons(harness);
    if (!button) throw new Error("No triage button");
    await click(harness, button);
}

function checkboxNamed(harness: Harness, title: string): HTMLInputElement {
    const label = Array.from(harness.body.querySelectorAll("label")).find((item) => item.textContent?.trim() === title);
    const input = label?.querySelector("input[type=checkbox]");
    if (!(input instanceof harness.window.HTMLInputElement)) throw new Error(`No checkbox for ${title}`);
    return input;
}

describe("home marks", () => {
    test("snoozing a warning sends its mark and moves it to the snoozed list", async () => {
        const harness = await setup({ fake: undefined, report: report({ warnings: [warning("a"), warning("b")] }) } as Partial<Fake>);
        await snoozeWith(harness, "Title a", "tomorrow");
        const mark = harness.fake.marks.find((item) => item.key === "a");
        expect(mark?.kind).toBe("warning");
        expect(typeof mark?.until).toBe("string");
        expect(rowsIn(harness, "warnings").map((row) => row.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("Title b")]));
        expect(rowsIn(harness, "warnings").some((row) => row.textContent?.includes("Title a"))).toBe(false);
        expect(harness.body.textContent).toContain("1 hidden");
    });

    test("Until restored writes a null time and Restore brings the warning back", async () => {
        const harness = await setup({ report: report({ warnings: [warning("a")] }) });
        await snoozeWith(harness, "Title a", "restore");
        expect(harness.fake.marks.find((item) => item.key === "a")?.until).toBeNull();
        await openHidden(harness);
        await click(harness, buttonNamed(harness.body, "Restore Title a"));
        expect(harness.fake.marks.some((item) => item.key === "a")).toBe(false);
        expect(rowsIn(harness, "warnings").some((row) => row.textContent?.includes("Title a"))).toBe(true);
    });

    test("setting a suggestion aside removes it, lists it under the hidden line, and Restore brings it back", async () => {
        const harness = await setup({
            report: report({ suggestions: [{ taskId: "mbp-9", title: "Write the docs", reason: "Gap" }] }),
            titles: new Map([["mbp-9", "Write the docs"]]),
            available: ["mbp-9"],
        });
        await openSection(harness, "Suggested next");
        await click(harness, buttons(harness.body, "Not now")[0]!);
        await click(harness, laterConfirm(harness));
        expect(harness.fake.marks.find((item) => item.key === "mbp-9")?.kind).toBe("task");
        expect(harness.body.textContent).toContain("All suggested tasks are in progress, finished, queued or set aside.");
        await openHidden(harness);
        await click(harness, buttonNamed(harness.body, "Restore Write the docs"));
        expect(harness.fake.marks.some((item) => item.key === "mbp-9")).toBe(false);
        expect(harness.body.textContent).toContain("Write the docs");
    });

    test("a set-aside task holding up open work shows a Restore row without Snooze, and leaves its warnings alone", async () => {
        const harness = await setup({
            report: report({ warnings: [warning("a", { taskIds: ["mbp-5"] })] }),
            marks: [{ kind: "task", key: "mbp-5", until: null, createdAt: "2026-12-19T00:00:00Z" }],
            titles: new Map([["mbp-5", "Refactor the store"]]),
            waiting: new Map([["mbp-5", ["mbp-6", "mbp-7"]]]),
        });
        const holding = rowsIn(harness, "warnings")[0]!;
        expect(holding.textContent).toContain("Set aside, and 2 open tasks wait on it.");
        expect(holding.textContent).toContain("2 open tasks wait on it.");
        expect(holding.querySelector("button[aria-label^='Later:']")).toBeNull();
        expect(rowsIn(harness, "warnings").some((row) => row.textContent?.includes("Title a"))).toBe(true);
    });

    test("Triage starts with the P3 to P5 proposals checked and writes only those, each with expectedPriority 0", async () => {
        const harness = await setup({
            report: report({ proposedPriorities: [
                { taskId: "mbp-1", priority: 1, reason: "r" },
                { taskId: "mbp-2", priority: 3, reason: "r" },
                { taskId: "mbp-3", priority: 5, reason: "r" },
            ] }),
            unrated: [
                { taskId: "mbp-1", title: "One" },
                { taskId: "mbp-2", title: "Two" },
                { taskId: "mbp-3", title: "Three" },
            ],
        }, 3);
        await openTriage(harness);
        expect(checkboxNamed(harness, "Two").checked).toBe(true);
        expect(checkboxNamed(harness, "One").checked).toBe(false);
        await click(harness, buttons(harness.body, "Apply selected")[0]!);
        expect(updateCalls(harness.fake)).toEqual([
            { ref: "mbp-2", priority: 3, expectedPriority: 0 },
            { ref: "mbp-3", priority: 5, expectedPriority: 0 },
        ]);
        expect(harness.body.textContent).toContain("Rated 2 tasks.");
    });

    test("a conflict is skipped and counted, and the rest continue", async () => {
        const harness = await setup({
            report: report({ proposedPriorities: [
                { taskId: "mbp-2", priority: 3, reason: "r" },
                { taskId: "mbp-3", priority: 4, reason: "r" },
            ] }),
            unrated: [{ taskId: "mbp-2", title: "Two" }, { taskId: "mbp-3", title: "Three" }],
            answerUpdate: (taskId) => taskId === "mbp-2"
                ? { ok: false, code: "conflict", message: "Changed." }
                : { ok: true, result: {} },
        }, 2);
        await openTriage(harness);
        await click(harness, buttons(harness.body, "Apply selected")[0]!);
        expect(updateCalls(harness.fake).map((call) => call.ref)).toEqual(["mbp-2", "mbp-3"]);
        expect(harness.body.textContent).toContain("Rated 1 task. 1 had changed and was left alone.");
    });

    test("another failure stops the run, shows its message in the section and leaves the rest", async () => {
        const harness = await setup({
            report: report({ proposedPriorities: [
                { taskId: "mbp-2", priority: 3, reason: "r" },
                { taskId: "mbp-3", priority: 4, reason: "r" },
            ] }),
            unrated: [{ taskId: "mbp-2", title: "Two" }, { taskId: "mbp-3", title: "Three" }],
            answerUpdate: () => ({ ok: false, code: "invalid_request", message: "Priority is out of range." }),
        }, 2);
        await openTriage(harness);
        await click(harness, buttons(harness.body, "Apply selected")[0]!);
        expect(updateCalls(harness.fake).map((call) => call.ref)).toEqual(["mbp-2"]);
        const alert = harness.body.querySelector('[role="alert"]');
        expect(alert?.textContent).toContain("Priority is out of range.");
    });

    test("a P1 proposal writes nothing until Approve P1 is pressed in the confirmation, then exactly one write", async () => {
        const harness = await setup({
            report: report({ proposedPriorities: [{ taskId: "mbp-12", priority: 1, reason: "Blocks release" }] }),
            unrated: [{ taskId: "mbp-12", title: "Cut the release" }],
        }, 1);
        await openTriage(harness);
        expect(checkboxNamed(harness, "Cut the release").checked).toBe(false);
        await click(harness, checkboxNamed(harness, "Cut the release"));
        await click(harness, buttons(harness.body, "Apply selected")[0]!);
        expect(harness.body.textContent).toContain("Approve high priority?");
        expect(harness.body.ownerDocument.activeElement?.textContent).toBe("Cancel");
        expect(updateCalls(harness.fake)).toEqual([]);
        await click(harness, buttons(harness.body, "Cancel")[0]!);
        expect(updateCalls(harness.fake)).toEqual([]);
        expect(checkboxNamed(harness, "Cut the release").checked).toBe(true);
        await click(harness, buttons(harness.body, "Apply selected")[0]!);
        await click(harness, buttons(harness.body, "Approve P1")[0]!);
        expect(updateCalls(harness.fake)).toEqual([{ ref: "mbp-12", priority: 1, expectedPriority: 0 }]);
    });

    test("a task rated elsewhere leaves the triage count on the next read without a press", async () => {
        const harness = await setup({
            report: report({ proposedPriorities: [{ taskId: "mbp-2", priority: 3, reason: "r" }] }),
            unrated: [{ taskId: "mbp-2", title: "Two" }],
        }, 1);
        expect(triageButtons(harness).length).toBe(1);
        harness.rateElsewhere(3);
        harness.fake.unrated = [];
        await harness.remount();
        expect(triageButtons(harness).length).toBe(0);
        expect(harness.body.textContent).toContain("All triaged");
    });

    test("a double press on Apply selected writes once", async () => {
        let release: () => void = () => {};
        const harness = await setup({
            report: report({ proposedPriorities: [{ taskId: "mbp-2", priority: 3, reason: "r" }] }),
            unrated: [{ taskId: "mbp-2", title: "Two" }],
            answerUpdate: () => new Promise<Reply>((resolve) => { release = () => resolve({ ok: true, result: {} }); }),
        }, 1);
        await openTriage(harness);
        const apply = buttons(harness.body, "Apply selected")[0]!;
        await act(async () => { apply.click(); apply.click(); });
        await act(async () => { release(); });
        await harness.settle();
        expect(updateCalls(harness.fake).length).toBe(1);
    });

    test("a failed write leaves focus where the person put it, also when a later refresh shortens the list", async () => {
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const harness = await setup({
            report: report({ warnings: [warning("a"), warning("b"), warning("c")] }),
            answerMark: async () => {
                await gate;
                harness.fake.report = report({ warnings: [warning("a"), warning("c")] });
                return { ok: false, code: "unavailable", message: "The change was not saved." };
            },
        });
        await snoozeWith(harness, "Title b", "tomorrow");
        const elsewhere = harness.body.querySelector<HTMLElement>(".arc-home-toggle")!;
        await act(async () => { elsewhere.focus(); });
        release();
        await harness.settle();
        expect(rowsIn(harness, "warnings").length).toBe(2);
        expect(harness.window.document.activeElement).toBe(elsewhere);
    });

    test("a successful write does not pull focus out of another control focused meanwhile", async () => {
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const harness = await setup({
            report: report({ warnings: [warning("a"), warning("b"), warning("c")] }),
            answerMark: async () => { await gate; return null; },
        });
        await snoozeWith(harness, "Title b", "tomorrow");
        const other = harness.body.querySelector<HTMLElement>(".arc-home-toggle")!;
        await act(async () => { other.focus(); });
        release();
        await harness.settle();
        expect(rowsIn(harness, "warnings").length).toBe(2);
        expect(harness.window.document.activeElement).toBe(other);
    });

    test("focus after Restore moves to the next hidden row, the previous one at the end, and out of the list after the last", async () => {
        const harness = await setup({ report: report({ warnings: [warning("a"), warning("b"), warning("c")] }) });
        for (const title of ["Title a", "Title b", "Title c"]) await snoozeWith(harness, title, "restore");
        await openHidden(harness);
        const restoreFocused = async (title: string) => {
            const button = buttonNamed(harness.body, `Restore ${title}`);
            await act(async () => { button.focus(); });
            await click(harness, button);
            return harness.window.document.activeElement;
        };
        expect((await restoreFocused("Title b"))?.getAttribute("aria-label")).toBe("Restore Title c");
        expect((await restoreFocused("Title c"))?.getAttribute("aria-label")).toBe("Restore Title a");
        expect((await restoreFocused("Title a"))?.classList.contains("arc-home-toggle")).toBe(true);
    });

    test("focus after a row leaves moves to the next row, the previous row at the end, and the heading when it was the only row", async () => {
        const harness = await setup({ report: report({ warnings: [warning("a"), warning("b"), warning("c")] }) });
        await snoozeWith(harness, "Title b", "tomorrow");
        expect(harness.window.document.activeElement?.getAttribute("aria-label")).toBe('Later: Title c');
        await snoozeWith(harness, "Title c", "tomorrow");
        expect(harness.window.document.activeElement?.getAttribute("aria-label")).toBe('Later: Title a');
        await snoozeWith(harness, "Title a", "tomorrow");
        expect(harness.window.document.activeElement?.classList.contains("arc-home-toggle")).toBe(true);
    });
});
