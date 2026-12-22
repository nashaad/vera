import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { ReactElement } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";

import { HomeSummary, type HomeSummaryProps } from "../../clients/ui/src/pages/arc/home/HomeSummary.tsx";
import { PriorityBar } from "../../clients/ui/src/pages/arc/home/PriorityBar.tsx";
import { editorGlobals } from "./editor-dom.ts";
import { report } from "./arc-home-fixtures.ts";

interface Mounted {
    readonly container: HTMLElement;
    close(): Promise<void>;
}

let closers: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const close of closers.reverse()) await close();
    closers = [];
});

// Renders into happy-dom, with the globals React needs, and restores them on close.
async function mount(element: ReactElement): Promise<Mounted> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        ...editorGlobals(window), window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent,
        KeyboardEvent: window.KeyboardEvent, IS_REACT_ACT_ENVIRONMENT: true,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        getComputedStyle: window.getComputedStyle.bind(window),
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    await act(async () => { root.render(element); });
    const close = async () => {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    };
    closers.push(close);
    return { container: container as unknown as HTMLElement, close };
}

// Records each priority that a click opens.
function recordOpens(): { calls: number[]; onOpen(priority: number): void } {
    const calls: number[] = [];
    return { calls, onOpen: (priority: number) => { calls.push(priority); } };
}

async function click(element: Element): Promise<void> {
    await act(async () => { (element as HTMLElement).click(); });
}

function part(container: HTMLElement, priority: number): HTMLButtonElement | null {
    return container.querySelector<HTMLButtonElement>(`.arc-home-priority-part[data-priority="${priority}"]`);
}

function legendButton(container: HTMLElement, label: string): HTMLButtonElement {
    const found = Array.from(container.querySelectorAll<HTMLButtonElement>(".arc-home-priority-item")).find((item) => item.getAttribute("aria-label") === label);
    if (!found) throw new Error(`No legend button "${label}"`);
    return found;
}

const SAMPLE = new Map<number, number>([[1, 19], [2, 0], [3, 400], [4, 1], [5, 0], [0, 656]]);

describe("PriorityBar", () => {
    test("each non-zero part grows with its count and zero parts are left out", async () => {
        const opens = recordOpens();
        const view = await mount(<PriorityBar counts={SAMPLE} onOpen={opens.onOpen} action={null} />);
        expect(part(view.container, 1)?.style.flexGrow).toBe("19");
        expect(part(view.container, 3)?.style.flexGrow).toBe("400");
        expect(part(view.container, 4)?.style.flexGrow).toBe("1");
        expect(part(view.container, 0)?.style.flexGrow).toBe("656");
        expect(part(view.container, 2)).toBeNull();
        expect(part(view.container, 5)).toBeNull();
    });

    test("parts appear in priority order with Not rated last", async () => {
        const opens = recordOpens();
        const view = await mount(<PriorityBar counts={SAMPLE} onOpen={opens.onOpen} action={null} />);
        const order = Array.from(view.container.querySelectorAll<HTMLElement>(".arc-home-priority-part")).map((node) => node.dataset.priority);
        expect(order).toEqual(["1", "3", "4", "0"]);
    });

    test("the bar is a labelled group and each part names its count", async () => {
        const opens = recordOpens();
        const view = await mount(<PriorityBar counts={SAMPLE} onOpen={opens.onOpen} action={null} />);
        expect(view.container.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Open tasks by priority");
        expect(part(view.container, 1)?.getAttribute("aria-label")).toBe("19 open P1 tasks");
        expect(part(view.container, 0)?.getAttribute("aria-label")).toBe("656 open tasks not rated");
        expect(part(view.container, 4)?.title).toBe("1 open P4 task");
    });

    test("singular counts read as one task", async () => {
        const opens = recordOpens();
        const view = await mount(<PriorityBar counts={new Map([[4, 1], [0, 1]])} onOpen={opens.onOpen} action={null} />);
        expect(part(view.container, 4)?.getAttribute("aria-label")).toBe("1 open P4 task");
        expect(part(view.container, 0)?.getAttribute("aria-label")).toBe("1 open task not rated");
    });

    test("clicking a part opens that priority, and Not rated opens priority 0", async () => {
        const opens = recordOpens();
        const view = await mount(<PriorityBar counts={SAMPLE} onOpen={opens.onOpen} action={null} />);
        await click(part(view.container, 1)!);
        await click(part(view.container, 0)!);
        expect(opens.calls).toEqual([1, 0]);
    });

    test("the legend lists all six, zeros as plain text, and clicks open the same lists", async () => {
        const opens = recordOpens();
        const view = await mount(<PriorityBar counts={SAMPLE} onOpen={opens.onOpen} action={null} />);
        const legend = Array.from(view.container.querySelectorAll(".arc-home-priority-legend li")).map((node) => node.textContent);
        expect(legend).toEqual(["P119", "P20", "P3400", "P41", "P50", "Not rated656"]);
        expect(view.container.querySelectorAll(".arc-home-priority-item").length).toBe(6);
        expect(view.container.querySelectorAll("button.arc-home-priority-item").length).toBe(4);
        await click(legendButton(view.container, "400 open P3 tasks"));
        await click(legendButton(view.container, "656 open tasks not rated"));
        expect(opens.calls).toEqual([3, 0]);
    });

    test("the action sits in the legend row", async () => {
        const opens = recordOpens();
        const view = await mount(<PriorityBar counts={SAMPLE} onOpen={opens.onOpen} action={<button type="button">Triage 656 tasks</button>} />);
        const row = view.container.querySelector(".arc-home-priority-legend-row");
        expect(row?.lastElementChild?.textContent).toBe("Triage 656 tasks");
    });

    test("with no open tasks there is no bar, only the muted line", async () => {
        const opens = recordOpens();
        const view = await mount(<PriorityBar counts={new Map([[0, 0], [1, 0]])} onOpen={opens.onOpen} action={<span>All triaged</span>} />);
        expect(view.container.querySelector('[role="group"]')).toBeNull();
        expect(view.container.querySelector(".arc-home-priority-bar")).toBeNull();
        expect(view.container.textContent).toBe("No open tasks.");
    });

});

function summaryProps(extra: Partial<HomeSummaryProps> = {}): HomeSummaryProps {
    return {
        report: report(), stale: false, now: new Date("2026-12-20T12:00:00Z"),
        priorityCounts: new Map([[1, 19], [2, 0], [3, 400], [0, 656]]), readFailed: false,
        assessor: { provider: "prov", model: "model-x", contextWindow: null }, running: false, error: null,
        cancelled: false, noteCount: 0, triageNotice: null,
        onAssess() {}, onCancel() {}, onConfigure() {}, onOpenPriority() {}, onTriage() {},
        ...extra,
    };
}

describe("Health card summary", () => {
    test("the status pill is gone, whatever the status", async () => {
        const view = await mount(<HomeSummary {...summaryProps({ report: report({ status: "clear" }) })} />);
        const text = view.container.textContent ?? "";
        expect(view.container.querySelector(".arc-home-status")).toBeNull();
        expect(text).not.toContain("No active warnings");
        expect(text).not.toContain("Needs attention");
        expect(text).not.toContain("Watch");
    });

    test("a stale report says Reassess to update", async () => {
        const view = await mount(<HomeSummary {...summaryProps({ stale: true })} />);
        expect(view.container.textContent).toContain("Reassess to update");
    });

    test("a current report shows no reassess line and no empty box in its place", async () => {
        const view = await mount(<HomeSummary {...summaryProps({ stale: false })} />);
        expect(view.container.textContent).not.toContain("Reassess to update");
        const empty = Array.from(view.container.querySelectorAll<HTMLElement>(".arc-home-card p.arc-home-muted")).filter((node) => node.textContent?.trim() === "");
        expect(empty.length).toBe(0);
    });

    test("the P1 and P2 chips are replaced by the priority bar", async () => {
        const view = await mount(<HomeSummary {...summaryProps()} />);
        expect(view.container.querySelector(".arc-home-chips")).toBeNull();
        expect(view.container.querySelector('[role="group"][aria-label="Open tasks by priority"]')).not.toBeNull();
    });

    test("Triage shows the untriaged count at the right of the legend", async () => {
        const view = await mount(<HomeSummary {...summaryProps()} />);
        const row = view.container.querySelector(".arc-home-priority-legend-row");
        expect(row?.querySelector(".arc-home-link")?.textContent).toContain("Triage 656 tasks");
    });

    test("when everything is triaged the bar shows All triaged", async () => {
        const view = await mount(<HomeSummary {...summaryProps({ priorityCounts: new Map([[1, 2]]) })} />);
        expect(view.container.querySelector(".arc-home-priority-legend-row")?.textContent).toContain("All triaged");
    });
});
