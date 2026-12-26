import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";

import { DependenciesSection } from "../../clients/ui/src/pages/arc/home/DependenciesSection.tsx";
import { PrioritiesSection } from "../../clients/ui/src/pages/arc/home/PrioritiesSection.tsx";
import { SuggestedSection } from "../../clients/ui/src/pages/arc/home/SuggestedSection.tsx";
import { sectionHeads } from "../../clients/ui/src/pages/arc/home/section-counts.ts";
import { ThingsToDoSection } from "../../clients/ui/src/pages/arc/home/ThingsToDoSection.tsx";
import { TodoCard } from "../../clients/ui/src/pages/arc/home/TodoCard.tsx";
import { thingsToDo, type ThingsToDo, type TodoCard as TodoCardModel } from "../../clients/ui/src/pages/arc/home/things-to-do.ts";
import type { HomeWrites } from "../../clients/ui/src/pages/arc/home/use-home-writes.ts";
import type { NamedTask } from "../../packages/arc/src/health/report-types.ts";
import { report, sources, warning } from "./arc-home-fixtures.ts";
import { leftOutLines } from "../../packages/arc/src/health/left-out.ts";

const NOW = new Date("2026-12-20T12:00:00Z");
const noop = () => {};
const writes: HomeWrites = { busy: false, error: null, status: null, setMark: async () => true, clearMark: async () => true, ratePriorities: async () => true };
const noTasks = new Map<string, NamedTask>();
const available = new Set<string>();

function card(extra: Partial<TodoCardModel> = {}): TodoCardModel {
    return {
        key: "warning:a", kind: "stuck", title: "Title a", reasons: ["Explains a."], inferred: false,
        lead: "mbp-1", taskIds: ["mbp-1"], moreTasks: 0, strip: null, warningKeys: ["a"], ...extra,
    };
}

function cardProps() {
    return { disabled: false, openTask: noop, onDraft: null, onLater: noop, onRestore: noop };
}

function renderThings(things: ThingsToDo, openTask: (id: string) => void = noop): string {
    return renderToStaticMarkup(<ThingsToDoSection things={things} writes={writes} openTask={openTask} />);
}

function cardsFor(warnings: ReturnType<typeof warning>[]): ThingsToDo {
    return thingsToDo({ report: report({ warnings }), marks: [], later: [], tasks: noTasks, now: NOW });
}

// A throwaway DOM for the tests that click. Restores the globals it replaced.
async function mountDom(node: ReactNode) {
    const window = new Window({ url: "https://example.test" });
    const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    await act(async () => { root.render(node); });
    const dispose = async () => {
        await act(async () => { root.unmount(); });
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    };
    return { window, container, dispose };
}

function buttonWith(root: ParentNode, text: string): HTMLButtonElement {
    const found = Array.from(root.querySelectorAll("button")).find((button) => button.textContent?.trim() === text);
    if (!found) throw new Error(`no button "${text}"`);
    return found;
}

describe("things to do", () => {
    test("each finding kind gets its own card", () => {
        const kinds = ["stuck", "recurring_failure", "neglected_foundation", "uneven_progress", "objective_gap"] as const;
        const html = renderThings(cardsFor(kinds.map((kind, index) => warning(`k${index}`, { kind, taskIds: [`mbp-${index + 1}`] }))));
        for (const kind of kinds) expect(html).toContain(`data-kind="${kind}"`);
    });

    test("two reasons on one card render as two muted lines", () => {
        const html = renderToStaticMarkup(<TodoCard card={card({ reasons: ["First reason.", "Second reason."] })} {...cardProps()} />);
        expect(html).toContain('<p class="arc-home-muted">First reason.</p>');
        expect(html).toContain('<p class="arc-home-muted">Second reason.</p>');
    });

    test("an inferred card says so in visible text", () => {
        const html = renderToStaticMarkup(<TodoCard card={card({ inferred: true })} {...cardProps()} />);
        expect(html).toContain("Inferred, not recorded in Arc");
    });

    test("more tasks than ids say how many", () => {
        const html = renderToStaticMarkup(<TodoCard card={card({ taskIds: ["mbp-1", "mbp-2"], moreTasks: 3 })} {...cardProps()} />);
        expect(html).toContain(">mbp-1</button>");
        expect(html).toContain(">mbp-2</button>");
        expect(html).toContain("and 3 more tasks");
    });

    test("a chain strip replaces the id chips and shows the rest as a count", () => {
        const steps: NamedTask[] = [{ taskId: "mbp-1", title: "Restrict access", state: "open" }];
        const html = renderToStaticMarkup(<TodoCard card={card({ strip: { steps, more: 2 }, taskIds: ["mbp-1"], moreTasks: 2 })} {...cardProps()} />);
        expect(html).toContain("Restrict access");
        expect(html).toContain("+2 more");
        expect(html).not.toContain("and 2 more tasks");
        expect(html).not.toContain("arc-home-id");
    });

    test("a card with no task offers Draft a task only when drafting is possible", () => {
        const withDraft = renderToStaticMarkup(<TodoCard card={card({ lead: null })} {...cardProps()} onDraft={noop} />);
        const without = renderToStaticMarkup(<TodoCard card={card({ lead: null })} {...cardProps()} onDraft={null} />);
        expect(withDraft).toContain("Draft a task");
        expect(without).not.toContain("Draft a task");
    });

    test("a holding card offers Restore and no Later", () => {
        const html = renderToStaticMarkup(<TodoCard card={card({ kind: "holding", key: "holding:mbp-5", lead: "mbp-5", warningKeys: [] })} {...cardProps()} />);
        expect(html).toContain("Restore");
        expect(html).not.toContain("Later: ");
    });

    test("an empty list says so", () => {
        expect(renderThings({ cards: [], done: [] })).toContain("Nothing to do.");
    });

    test("done rows show without a Nothing to do line once something is done", () => {
        const html = renderThings({ cards: [], done: [{ key: "done:mbp-3", taskId: "mbp-3", title: "Finished" }] });
        expect(html).toContain("Finished");
        expect(html).not.toContain("Nothing to do.");
    });

    test("a long list shows six cards and then a button for 20 more", () => {
        const warnings = Array.from({ length: 34 }, (_, index) => warning(`w${index}`));
        const html = renderThings(cardsFor(warnings));
        expect(html.match(/<li>/g)?.length).toBe(6);
        expect(html).toContain("Show 20 more");
    });

    test("eight cards show six and a button for the other two", () => {
        const warnings = Array.from({ length: 8 }, (_, index) => warning(`w${index}`));
        const html = renderThings(cardsFor(warnings));
        expect(html.match(/<li>/g)?.length).toBe(6);
        expect(html).toContain("Show 2 more");
    });

    test("the section head counts open things and the done meter", () => {
        const things: ThingsToDo = { cards: [card()], done: [{ key: "done:mbp-3", taskId: "mbp-3", title: "Finished" }] };
        const heads = sectionHeads({ dependencies: report(), things, priorityCounts: null });
        expect(heads.titles.warnings).toBe("1 thing to do");
        expect(heads.tails.warnings).toEqual({ text: "1 of 2 done", progress: { done: 1, total: 2 } });
    });

    test("the section head has no tail when nothing is done, since the hidden line says what is hidden", () => {
        const heads = sectionHeads({ dependencies: report(), things: { cards: [], done: [] }, priorityCounts: null });
        expect(heads.titles.warnings).toBe("Things to do");
        expect(heads.tails.warnings).toBeNull();
    });

    test("report text is shown as typed, not as markup", () => {
        const html = renderToStaticMarkup(<TodoCard card={card({ title: "<b>bold</b>" })} {...cardProps()} />);
        expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
        expect(html).not.toContain("<b>bold</b>");
    });
});

describe("things to do actions", () => {
    test("Later on a card snoozes every warning key it stands for", async () => {
        const calls: string[][] = [];
        const recording: HomeWrites = { ...writes, setMark: async (_section, _kind, keys) => { calls.push([...keys]); return true; } };
        const things: ThingsToDo = { cards: [card({ warningKeys: ["a", "b"] })], done: [] };
        const dom = await mountDom(<ThingsToDoSection things={things} writes={recording} openTask={noop} />);
        try {
            await act(async () => { dom.container.querySelector<HTMLButtonElement>('button[aria-label="Later: Title a"]')!.click(); });
            const confirm = Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>(".session-button-primary")).find((button) => button.textContent?.trim() === "Hide")!;
            await act(async () => { confirm.click(); });
            expect(calls).toEqual([["a", "b"]]);
        } finally {
            await dom.dispose();
        }
    });

    test("Restore on a holding card clears its task mark", async () => {
        const calls: string[][] = [];
        const recording: HomeWrites = { ...writes, clearMark: async (_section, _kind, keys) => { calls.push([...keys]); return true; } };
        const things: ThingsToDo = { cards: [card({ kind: "holding", key: "holding:mbp-5", lead: "mbp-5", warningKeys: [] })], done: [] };
        const dom = await mountDom(<ThingsToDoSection things={things} writes={recording} openTask={noop} />);
        try {
            await act(async () => { buttonWith(dom.container, "Restore").click(); });
            expect(calls).toEqual([["mbp-5"]]);
        } finally {
            await dom.dispose();
        }
    });

    test("a strip step opens its own task", async () => {
        const opened: string[] = [];
        const steps: NamedTask[] = [{ taskId: "mbp-1", title: "First step", state: "open" }, { taskId: "mbp-2", title: "Second step", state: "open" }];
        const things: ThingsToDo = { cards: [card({ strip: { steps, more: 0 } })], done: [] };
        const dom = await mountDom(<ThingsToDoSection things={things} writes={writes} openTask={(id) => opened.push(id)} />);
        try {
            await act(async () => { dom.container.querySelectorAll<HTMLButtonElement>(".arc-home-todo-step")[1]!.click(); });
            expect(opened).toEqual(["mbp-2"]);
        } finally {
            await dom.dispose();
        }
    });
});

describe("dependencies titles", () => {
    test("a chain step shows its title, and a missing title is left out", () => {
        const withTitle = new Map<string, NamedTask>([["mbp-1", { taskId: "mbp-1", title: "Restrict access", state: "open" }]]);
        const html = renderToStaticMarkup(<DependenciesSection report={report({ chains: [{ tasks: ["mbp-1", "mbp-2"], others: [], waiting: 1 }] })} marks={[]} later={[]} writes={writes} now={NOW} tasks={withTitle} available={available} openTask={noop} />);
        expect(html).toContain("Restrict access");
        expect(html).not.toContain("undefined");
    });

    test("a possible link names both tasks with their titles", () => {
        const withTitles = new Map<string, NamedTask>([["mbp-1", { taskId: "mbp-1", title: "First", state: "open" }], ["mbp-2", { taskId: "mbp-2", title: "Second", state: "open" }]]);
        const html = renderToStaticMarkup(<DependenciesSection report={report({
            possibleLinks: [{ task: "mbp-1", waitsOn: "mbp-2", quote: "q", verdict: "waits", reason: null }],
        })} marks={[]} later={[]} writes={writes} now={NOW} tasks={withTitles} available={available} openTask={noop} />);
        expect(html).toContain('mbp-1 &quot;First&quot; may wait on mbp-2 &quot;Second&quot;.');
    });

    test("an unclear possible link says the two may be linked", () => {
        const html = renderToStaticMarkup(<DependenciesSection report={report({
            possibleLinks: [{ task: "mbp-1", waitsOn: "mbp-2", quote: "q", verdict: "unclear", reason: null }],
        })} marks={[]} later={[]} writes={writes} now={NOW} tasks={noTasks} available={available} openTask={noop} />);
        expect(html).toContain("mbp-1 and mbp-2 may be linked.");
    });
});

describe("dependencies", () => {
    test("a chain reads in work order with its accessible name", () => {
        const chains = [{ tasks: ["mbp-1", "mbp-2", "mbp-3"], others: [], waiting: 2 }];
        const html = renderToStaticMarkup(<DependenciesSection report={report({ chains })} marks={[]} later={[]} writes={writes} now={NOW} tasks={noTasks} available={available} openTask={noop} />);
        expect(html).toContain('aria-label="First mbp-1, then mbp-2, then mbp-3"');
        expect(html).toContain("Recorded in Arc");
        expect(html).toContain("2 tasks waiting");
    });

    test("possible links, outside work and related tasks each get their heading", () => {
        const html = renderToStaticMarkup(<DependenciesSection report={report({
            possibleLinks: [{ task: "mbp-1", waitsOn: "mbp-2", quote: "after mbp-2", verdict: "waits", reason: "says so", }],
            outside: [{ id: "todo-9", waiting: ["mbp-4"] }],
            related: [{ taskIds: ["mbp-5", "mbp-6"], reason: "same area" }],
        })} marks={[]} later={[]} writes={writes} now={NOW} tasks={noTasks} available={available} openTask={noop} />);
        expect(html).toContain("Possible dependency");
        expect(html).toContain("&quot;after mbp-2&quot;");
        expect(html).toContain("Waiting on work outside this report");
        expect(html).toContain("todo-9");
        expect(html).toContain("Related tasks");
    });

    test("nothing open says so", () => {
        expect(renderToStaticMarkup(<DependenciesSection report={report()} marks={[]} later={[]} writes={writes} now={NOW} tasks={noTasks} available={available} openTask={noop} />)).toContain("No open dependencies.");
    });

    test("over 20 chains show 20 and a button", () => {
        const chains = Array.from({ length: 25 }, (_, index) => ({ tasks: [`mbp-${index}`, `mbp-${index + 100}`, `mbp-${index + 200}`], others: [], waiting: 2 }));
        const html = renderToStaticMarkup(<DependenciesSection report={report({ chains })} marks={[]} later={[]} writes={writes} now={NOW} tasks={noTasks} available={available} openTask={noop} />);
        expect(html.match(/<li>/g)?.length).toBe(20);
        expect(html).toContain("Show 5 more");
    });
});

describe("suggested next", () => {
    test("a need without a task says so", () => {
        const html = renderToStaticMarkup(<SuggestedSection report={report({ suggestions: [{ taskId: null, title: "Write docs", reason: "Gap" }] })} marks={[]} later={[]} writes={writes} now={NOW} tasks={noTasks} available={available} openTask={noop} onNewTask={noop} />);
        expect(html).toContain("Draft a task");
        expect(html).toContain("Write docs");
    });

    test("none says nothing suggested", () => {
        expect(renderToStaticMarkup(<SuggestedSection report={report()} marks={[]} later={[]} writes={writes} now={NOW} tasks={noTasks} available={available} openTask={noop} />)).toContain("Nothing suggested.");
    });
});

describe("priorities", () => {
    const counts = new Map([[1, 2], [3, 1]]);

    test("the chips show each priority, and a zero is plain text", () => {
        const html = renderToStaticMarkup(<PrioritiesSection counts={counts} highPriority={null} triageNotice={null} openPriority={noop} onTriage={noop} />);
        expect(html).toContain('<button type="button" class="arc-home-chip">P1 <b>2</b></button>');
        expect(html).toContain('<span class="arc-home-chip">P2 <b>0</b></span>');
    });

    test("untriaged tasks link to the triage dialog", () => {
        const html = renderToStaticMarkup(<PrioritiesSection counts={new Map([[0, 2]])} highPriority={null} triageNotice={null} openPriority={noop} onTriage={noop} />);
        expect(html).toContain(">2 untriaged</button>");
    });

    test("nothing untriaged says so", () => {
        const html = renderToStaticMarkup(<PrioritiesSection counts={counts} highPriority={null} triageNotice={null} openPriority={noop} onTriage={noop} />);
        expect(html).toContain("All triaged");
    });
});

describe("priority summary", () => {
    test("drafts and in-progress counts show under the chips while P1 and P2 tasks are open", () => {
        const html = renderToStaticMarkup(<PrioritiesSection counts={new Map([[1, 4]])} highPriority={{ open: 9, drafts: 3, inProgress: 2 }} triageNotice={null} openPriority={noop} onTriage={noop} />);
        expect(html).toContain("3 of 9 P1 and P2 tasks are drafts. 2 in progress.");
    });

    test("no summary when no P1 or P2 task is open", () => {
        const html = renderToStaticMarkup(<PrioritiesSection counts={new Map()} highPriority={{ open: 0, drafts: 0, inProgress: 0 }} triageNotice={null} openPriority={noop} onTriage={noop} />);
        expect(html).not.toContain("are drafts");
    });
});

describe("suggested next availability", () => {
    test("a suggestion for a task that is not available is left out", () => {
        const html = renderToStaticMarkup(<SuggestedSection report={report({ suggestions: [{ taskId: "mbp-9", title: "Queued already", reason: "r" }] })} marks={[]} later={[]} writes={writes} now={NOW} tasks={noTasks} available={new Set()} openTask={noop} />);
        expect(html).toContain("All suggested tasks are in progress, finished, queued or set aside.");
        expect(html).not.toContain("Queued already");
    });

    test("an available task shows its title, its id chip and Open task, and no queue button", () => {
        const html = renderToStaticMarkup(<SuggestedSection report={report({ suggestions: [{ taskId: "mbp-9", title: "Ready task", reason: "r" }] })} marks={[]} later={[]} writes={writes} now={NOW} tasks={noTasks} available={new Set(["mbp-9"])} openTask={noop} />);
        expect(html).toContain("Ready task");
        expect(html).toContain(">mbp-9</button>");
        expect(html).toContain("Open task");
        expect(html).toContain("Not now");
        expect(html.toLowerCase()).not.toContain("queue");
    });
});

describe("section heads", () => {
    test("sections report their counts, and priorities wait for open tasks", () => {
        const full = report({
            warnings: [warning("a"), warning("b")],
            chains: [{ tasks: ["mbp-1", "mbp-2", "mbp-3"], others: [], waiting: 2 }],
            possibleLinks: [{ task: "mbp-1", waitsOn: "mbp-4", quote: "q", verdict: "unclear", reason: null }],
            outside: [{ id: "todo-9", waiting: ["mbp-5"] }],
            related: [{ taskIds: ["mbp-6", "mbp-7"], reason: "same area" }],
            suggestions: [{ taskId: null, title: "t", reason: "r" }],
            proposedPriorities: [{ taskId: "mbp-1", priority: 1, reason: "r" }],
        });
        const heads = sectionHeads({ dependencies: full, things: cardsFor(full.warnings), priorityCounts: new Map([[1, 3]]) });
        expect(heads.tails.dependencies).toEqual({ text: "3 waiting", progress: null });
        expect(heads.tails.suggested).toBeNull();
        expect(heads.tails.priorities).toEqual({ text: "3 open", progress: null });
    });

    test("priorities has no count while the report is loading", () => {
        expect(sectionHeads({ dependencies: null, things: null, priorityCounts: null }).tails.priorities).toBeNull();
    });
});

describe("show more and callbacks", () => {
    test("each press adds up to 20 cards and a priority click reports its number", async () => {
        const opened: number[] = [];
        const warnings = Array.from({ length: 34 }, (_, index) => warning(`w${index}`));
        const dom = await mountDom(<ThingsToDoSection things={cardsFor(warnings)} writes={writes} openTask={noop} />);
        try {
            expect(dom.container.querySelectorAll("li").length).toBe(6);
            await act(async () => { buttonWith(dom.container, "Show 20 more").click(); });
            expect(dom.container.querySelectorAll("li").length).toBe(26);
            await act(async () => { buttonWith(dom.container, "Show 8 more").click(); });
            expect(dom.container.querySelectorAll("li").length).toBe(34);
        } finally {
            await dom.dispose();
        }
        const priorities = await mountDom(<PrioritiesSection counts={new Map([[2, 4]])} highPriority={null} triageNotice={null} openPriority={(priority) => opened.push(priority)} onTriage={noop} />);
        try {
            await act(async () => { buttonWith(priorities.container, "P2 4").click(); });
            expect(opened).toEqual([2]);
        } finally {
            await priorities.dispose();
        }
    });
});

describe("left-out sentences", () => {
    test("none when nothing was left out", () => {
        expect(leftOutLines(sources())).toEqual([]);
    });

    test("singular and plural forms", () => {
        expect(leftOutLines(sources({ omitted: { openTasks: 1, finishedTasks: 2, bodies: 0, shortenedBodies: 0, shortenedNotes: ["n"], omittedNotes: [] } }))).toEqual([
            "1 open task left out.",
            "2 finished tasks left out.",
            "1 note shortened.",
        ]);
    });
});
