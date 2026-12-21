import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { act } from "react";

import { DependenciesSection } from "../../clients/ui/src/pages/arc/home/DependenciesSection.tsx";
import { PrioritiesSection } from "../../clients/ui/src/pages/arc/home/PrioritiesSection.tsx";
import { SuggestedSection } from "../../clients/ui/src/pages/arc/home/SuggestedSection.tsx";
import { sectionCount, sectionCountLabel, sectionHeads, visibleWarnings } from "../../clients/ui/src/pages/arc/home/section-counts.ts";
import { WarningsSection } from "../../clients/ui/src/pages/arc/home/WarningsSection.tsx";
import type { HealthMark, HealthReport, HealthWarning } from "../../packages/arc/src/health/report-types.ts";
import { report, snooze, sources, warning } from "./arc-home-fixtures.ts";
import { leftOutLines } from "../../packages/arc/src/health/left-out.ts";
import type { HomeWrites } from "../../clients/ui/src/pages/arc/home/use-home-writes.ts";

const NOW = new Date("2026-12-20T12:00:00Z");
const noop = () => {};
const writes: HomeWrites = { busy: false, error: null, status: null, setMark: async () => {}, clearMark: async () => {}, ratePriorities: async () => {}, addToQueue: async () => true };
const titles = new Map<string, string>();
const available = new Set<string>();

describe("warnings", () => {
    test("full list shows linked ids and the moved-on count, and the icon says a warning is inferred", () => {
        const html = renderToStaticMarkup(<WarningsSection report={report({ warnings: [warning("a", { basis: "inferred", taskIds: ["mbp-1", "mbp-2"], moreTasks: 3 })] })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />);
        expect(html).toContain('title="Inferred, not recorded in Arc"');
        expect(html).toContain('<span class="arc-visually-hidden">Inferred, not recorded in Arc</span>');
        expect(html).toContain(">mbp-1</button>");
        expect(html).toContain(">mbp-2</button>");
        expect(html).toContain("and 3 more tasks");
    });

    test("empty list says so", () => {
        expect(renderToStaticMarkup(<WarningsSection report={report()} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />)).toContain("No warnings.");
    });

    test("more than 20 rows show 20 and then a button for 14 more", () => {
        const warnings = Array.from({ length: 34 }, (_, index) => warning(`w${index}`));
        const html = renderToStaticMarkup(<WarningsSection report={report({ warnings })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />);
        expect(html.match(/<li>/g)?.length).toBe(20);
        expect(html).toContain("Show 14 more");
    });

    test("an expired snooze shows its warning again", () => {
        const result = visibleWarnings(report({ warnings: [warning("a")] }), [snooze("a", "2026-12-19T00:00:00Z")], NOW);
        expect(result.shown.map((item) => item.key)).toEqual(["a"]);
        expect(result.hidden).toBe(0);
    });

    test("a held snooze and a restore-later snooze hide their warnings and say how many", () => {
        const warnings = [warning("a"), warning("b"), warning("c")];
        const marks = [snooze("a", "2099-01-01T00:00:00Z"), snooze("b", null)];
        const html = renderToStaticMarkup(<WarningsSection report={report({ warnings })} marks={marks} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />);
        expect(sectionHeads({ report: report({ warnings }), marks, later: [], available, now: NOW, priorityCounts: new Map() }).tails.warnings).toBe("2 snoozed");
        expect(html).toContain("Title c");
        expect(html).not.toContain("Title a");
        expect(html).not.toContain("Title b");
    });

    test("report text is shown as typed, not as markup", () => {
        const html = renderToStaticMarkup(<WarningsSection report={report({ warnings: [warning("a", { title: "<b>bold</b>" })] })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />);
        expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
        expect(html).not.toContain("<b>bold</b>");
    });
});

describe("dependencies titles", () => {
    test("a chain step shows its title, and a missing title is left out", () => {
        const withTitle = new Map([["mbp-1", "Restrict access"]]);
        const html = renderToStaticMarkup(<DependenciesSection report={report({ chains: [{ tasks: ["mbp-1", "mbp-2"] }] })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={withTitle} available={available} openTask={noop} />);
        expect(html).toContain("Restrict access");
        expect(html).not.toContain("undefined");
    });

    test("a possible link names both tasks with their titles", () => {
        const withTitles = new Map([["mbp-1", "First"], ["mbp-2", "Second"]]);
        const html = renderToStaticMarkup(<DependenciesSection report={report({
            possibleLinks: [{ task: "mbp-1", waitsOn: "mbp-2", quote: "q", verdict: "waits", reason: null }],
        })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={withTitles} available={available} openTask={noop} />);
        expect(html).toContain('mbp-1 &quot;First&quot; may wait on mbp-2 &quot;Second&quot;.');
    });

    test("an unclear possible link says the two may be linked", () => {
        const html = renderToStaticMarkup(<DependenciesSection report={report({
            possibleLinks: [{ task: "mbp-1", waitsOn: "mbp-2", quote: "q", verdict: "unclear", reason: null }],
        })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />);
        expect(html).toContain("mbp-1 and mbp-2 may be linked.");
    });
});

describe("dependencies", () => {
    test("a chain reads in work order with its accessible name", () => {
        const chains = [{ tasks: ["mbp-1", "mbp-2", "mbp-3"] }];
        const html = renderToStaticMarkup(<DependenciesSection report={report({ chains })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />);
        expect(html).toContain('aria-label="First mbp-1, then mbp-2, then mbp-3"');
        expect(html).toContain("Recorded in Arc · 2 downstream");
    });

    test("possible links, outside work and related tasks each get their heading", () => {
        const html = renderToStaticMarkup(<DependenciesSection report={report({
            possibleLinks: [{ task: "mbp-1", waitsOn: "mbp-2", quote: "after mbp-2", verdict: "waits", reason: "says so", }],
            outside: [{ id: "todo-9", waiting: ["mbp-4"] }],
            related: [{ taskIds: ["mbp-5", "mbp-6"], reason: "same area" }],
        })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />);
        expect(html).toContain("Possible dependency");
        expect(html).toContain("&quot;after mbp-2&quot;");
        expect(html).toContain("Waiting on work outside this report");
        expect(html).toContain("todo-9");
        expect(html).toContain("Related tasks");
    });

    test("nothing open says so", () => {
        expect(renderToStaticMarkup(<DependenciesSection report={report()} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />)).toContain("No open dependencies.");
    });

    test("over 20 chains show 20 and a button", () => {
        const chains = Array.from({ length: 25 }, (_, index) => ({ tasks: [`mbp-${index}`, `mbp-${index + 100}`, `mbp-${index + 200}`] }));
        const html = renderToStaticMarkup(<DependenciesSection report={report({ chains })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />);
        expect(html.match(/<li>/g)?.length).toBe(20);
        expect(html).toContain("Show 5 more");
    });
});

describe("suggested next", () => {
    test("a need without a task says so", () => {
        const html = renderToStaticMarkup(<SuggestedSection report={report({ suggestions: [{ taskId: null, title: "Write docs", reason: "Gap" }] })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} onNewTask={noop} />);
        expect(html).toContain("Draft a task");
        expect(html).toContain("Write docs");
    });

    test("none says nothing suggested", () => {
        expect(renderToStaticMarkup(<SuggestedSection report={report()} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />)).toContain("Nothing suggested.");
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
        const html = renderToStaticMarkup(<SuggestedSection report={report({ suggestions: [{ taskId: "mbp-9", title: "Queued already", reason: "r" }] })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={new Set()} openTask={noop} />);
        expect(html).toContain("All available tasks are queued, in progress, waiting or set aside.");
        expect(html).not.toContain("Queued already");
    });

    test("an available task shows its title and its id chip", () => {
        const html = renderToStaticMarkup(<SuggestedSection report={report({ suggestions: [{ taskId: "mbp-9", title: "Ready task", reason: "r" }] })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={new Set(["mbp-9"])} openTask={noop} />);
        expect(html).toContain("Ready task");
        expect(html).toContain(">mbp-9</button>");
        expect(html).toContain("Add to queue");
    });
});

describe("section counts", () => {
    test("sections report their counts, and priorities wait for open tasks", () => {
        const full = report({
            warnings: [warning("a"), warning("b")],
            chains: [{ tasks: ["mbp-1", "mbp-2", "mbp-3"] }],
            possibleLinks: [{ task: "mbp-1", waitsOn: "mbp-4", quote: "q", verdict: "unclear", reason: null }],
            outside: [{ id: "todo-9", waiting: ["mbp-5"] }],
            related: [{ taskIds: ["mbp-6", "mbp-7"], reason: "same area" }],
            suggestions: [{ taskId: null, title: "t", reason: "r" }],
            proposedPriorities: [{ taskId: "mbp-1", priority: 1, reason: "r" }],
        });
        const marks = [snooze("a", null)];
        expect(sectionCount("warnings", full, marks, [], available, NOW)).toBe(1);
        expect(sectionCount("dependencies", full, marks, [], available, NOW)).toBe(4);
        expect(sectionCount("suggested", full, marks, [], available, NOW)).toBe(1);
    });

    test("labels say what a count is", () => {
        expect(sectionCountLabel("priorities", 3)).toBe("3 open");
        expect(sectionCountLabel("priorities", null)).toBeNull();
        expect(sectionCountLabel("warnings", 2)).toBe("2");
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

describe("show more and callbacks", () => {
    test("a button adds up to 20 rows and a priority click reports its number", async () => {
        const window = new Window({ url: "https://example.test" });
        const previous = new Map<string, PropertyDescriptor | undefined>();
        const globals = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
        for (const [key, value] of Object.entries(globals)) {
            previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        const opened: number[] = [];
        const warnings = Array.from({ length: 34 }, (_, index) => warning(`w${index}`));
        try {
            await act(async () => { root.render(<WarningsSection report={report({ warnings })} marks={[]} later={[]} writes={writes} now={NOW} taskTitles={titles} available={available} openTask={noop} />); });
            expect(container.querySelectorAll("li").length).toBe(20);
            const more = [...container.querySelectorAll("button")].find((button) => button.textContent === "Show 14 more")!;
            await act(async () => { more.click(); });
            expect(container.querySelectorAll("li").length).toBe(34);
            await act(async () => { root.render(<PrioritiesSection counts={new Map([[2, 4]])} highPriority={null} triageNotice={null} openPriority={(priority) => opened.push(priority)} onTriage={noop} />); });
            const priority = [...container.querySelectorAll("button")].find((button) => button.textContent === "P2 4")!;
            await act(async () => { priority.click(); });
            expect(opened).toEqual([2]);
        } finally {
            await act(async () => { root.unmount(); });
            for (const [key, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        }
    });
});
