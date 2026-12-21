import type { SnoozedCard, TodoCard } from "../../clients/ui/src/pages/arc/home/things-to-do.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { Window } from "happy-dom";

import type { HomeWritePlace, HomeWrites } from "../../clients/ui/src/pages/arc/home/use-home-writes.ts";
import type { LaterTask } from "../../packages/arc/src/health/report-types.ts";
import { editorGlobals } from "./editor-dom.ts";
import { warning } from "./arc-home-fixtures.ts";

// React and the components load after the DOM globals exist. Loaded earlier, React
// misses input events from happy-dom, so the value setter is seen as no change.
type ApproveModule = typeof import("../../clients/ui/src/pages/arc/home/ApproveRatings.tsx");
type HiddenModule = typeof import("../../clients/ui/src/pages/arc/home/HiddenList.tsx");
type SnoozeModule = typeof import("../../clients/ui/src/pages/arc/home/SnoozeDialog.tsx");
type TriageModule = typeof import("../../clients/ui/src/pages/arc/home/TriageDialog.tsx");

let act: typeof import("react").act;
let createRoot: typeof import("react-dom/client").createRoot;
let ApproveButtons: ApproveModule["ApproveButtons"];
let HiddenList: HiddenModule["HiddenList"];
let SnoozeDialog: SnoozeModule["SnoozeDialog"];
let TriageDialog: TriageModule["TriageDialog"];

const window = new Window({ url: "https://example.test/" });
const previous = new Map<string, PropertyDescriptor | undefined>();

beforeAll(async () => {
    const globals: Record<string, unknown> = {
        ...editorGlobals(window), window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
        KeyboardEvent: window.KeyboardEvent, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        getComputedStyle: window.getComputedStyle.bind(window),
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    ({ act } = await import("react"));
    ({ createRoot } = await import("react-dom/client"));
    ({ ApproveButtons } = await import("../../clients/ui/src/pages/arc/home/ApproveRatings.tsx"));
    ({ HiddenList } = await import("../../clients/ui/src/pages/arc/home/HiddenList.tsx"));
    ({ SnoozeDialog } = await import("../../clients/ui/src/pages/arc/home/SnoozeDialog.tsx"));
    ({ TriageDialog } = await import("../../clients/ui/src/pages/arc/home/TriageDialog.tsx"));
});

afterAll(() => {
    for (const [key, descriptor] of previous) {
        if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, descriptor);
    }
});

interface Mounted {
    readonly container: HTMLElement;
    unmount(): Promise<void>;
}

async function mount(node: ReactElement): Promise<Mounted> {
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);
    await act(async () => { root.render(node); });
    return {
        container,
        unmount: async () => {
            await act(async () => { root.unmount(); });
            container.remove();
        },
    };
}

// Matches the visible text, or the aria-label for icon-style buttons such as "Restore Hold task".
function buttonNamed(container: ParentNode, text: string): HTMLButtonElement {
    const found = [...container.querySelectorAll("button")].find((button) =>
        button.textContent?.trim() === text || button.getAttribute("aria-label") === text);
    if (found === undefined) throw new Error(`no button "${text}"`);
    return found as HTMLButtonElement;
}

function selectNamed(container: ParentNode, label: string): HTMLSelectElement {
    const found = container.querySelector(`select[aria-label="${label}"]`);
    if (found === null) throw new Error(`no select "${label}"`);
    return found as HTMLSelectElement;
}

async function choose(select: HTMLSelectElement, value: string): Promise<void> {
    const set = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set;
    set?.call(select, value);
    await act(async () => { select.dispatchEvent(new window.Event("change", { bubbles: true })); });
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    set?.call(input, value);
    await act(async () => { input.dispatchEvent(new window.Event("input", { bubbles: true })); });
}

async function click(element: Element): Promise<void> {
    await act(async () => { (element as HTMLElement).click(); });
}

async function escape(): Promise<void> {
    await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    });
}

function checkboxFor(container: ParentNode, title: string): HTMLInputElement {
    const label = [...container.querySelectorAll("label")].find((item) => item.textContent?.trim() === title);
    const input = label?.querySelector("input[type=checkbox]");
    if (!(input instanceof window.HTMLInputElement)) throw new Error(`no checkbox for ${title}`);
    return input as HTMLInputElement;
}

function tomorrowDay(): string {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

describe("SnoozeDialog", () => {
    test("the default return is a week and cancel keeps the item", async () => {
        const picks: Array<string | null> = [];
        let cancelled = 0;
        const view = await mount(<SnoozeDialog title="Ship notes" disabled={false}
            cancel={() => { cancelled += 1; }} pick={(until) => { picks.push(until); }} />);
        expect(selectNamed(view.container, "Return").value).toBe("week");
        await click(buttonNamed(view.container, "Hide"));
        expect(picks.length).toBe(1);
        expect(typeof picks[0]).toBe("string");
        await escape();
        expect(cancelled).toBe(1);
        await view.unmount();
    });

    test("Until I restore it picks null", async () => {
        const picks: Array<string | null> = [];
        const view = await mount(<SnoozeDialog title="Stuck work" disabled={false}
            cancel={() => {}} pick={(until) => { picks.push(until); }} />);
        await choose(selectNamed(view.container, "Return"), "restore");
        await click(buttonNamed(view.container, "Hide"));
        expect(picks).toEqual([null]);
        await view.unmount();
    });

    test("a picked day is sent as local midnight", async () => {
        const picks: Array<string | null> = [];
        const view = await mount(<SnoozeDialog title="Ship notes" disabled={false}
            cancel={() => {}} pick={(until) => { picks.push(until); }} />);
        await choose(selectNamed(view.container, "Return"), "date");
        const input = view.container.querySelector('input[type="date"]');
        if (!(input instanceof window.HTMLInputElement)) throw new Error("no date input");
        await type(input, "2027-03-02");
        await click(buttonNamed(view.container, "Hide"));
        expect(picks).toEqual([new Date("2027-03-02T00:00:00").toISOString()]);
        await view.unmount();
    });

    test("a day that is not after today blocks the pick", async () => {
        const picks: Array<string | null> = [];
        const view = await mount(<SnoozeDialog title="Ship notes" disabled={false}
            cancel={() => {}} pick={(until) => { picks.push(until); }} />);
        await choose(selectNamed(view.container, "Return"), "date");
        const input = view.container.querySelector('input[type="date"]');
        if (!(input instanceof window.HTMLInputElement)) throw new Error("no date input");
        await type(input, "2020-01-01");
        expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("Choose a later day.");
        expect(buttonNamed(view.container, "Hide").disabled).toBe(true);
        expect(picks).toEqual([]);
        await view.unmount();
    });
});

describe("TriageDialog", () => {
    const unrated = [
        { taskId: "mbp-1", title: "Urgent fix" },
        { taskId: "mbp-2", title: "Routine chore" },
        { taskId: "mbp-3", title: "Someday" },
    ];
    const proposals = [
        { taskId: "mbp-1", title: "Urgent fix", priority: 1 as const, reason: "Blocks the release." },
        { taskId: "mbp-2", title: "Routine chore", priority: 3 as const, reason: "Routine." },
    ];

    test("routine proposals start checked and only checked rows are applied", async () => {
        const applied: unknown[] = [];
        const view = await mount(<TriageDialog unrated={unrated} total={unrated.length} proposals={proposals} disabled={false}
            cancel={() => {}} apply={(ratings) => { applied.push(ratings); }} />);
        expect(checkboxFor(view.container, "Routine chore").checked).toBe(true);
        expect(checkboxFor(view.container, "Urgent fix").checked).toBe(false);
        await click(buttonNamed(view.container, "Apply selected"));
        expect(applied).toEqual([[{ taskId: "mbp-2", priority: 3 }]]);
        await view.unmount();
    });

    test("a P1 rating is never applied without the approval step", async () => {
        const applied: unknown[] = [];
        const view = await mount(<TriageDialog unrated={unrated} total={unrated.length} proposals={proposals} disabled={false}
            cancel={() => {}} apply={(ratings) => { applied.push(ratings); }} />);
        await click(checkboxFor(view.container, "Urgent fix"));
        await click(buttonNamed(view.container, "Apply selected"));
        expect(view.container.textContent).toContain("Approve high priority?");
        expect(applied).toEqual([]);
        await click(buttonNamed(view.container, "Cancel"));
        expect(applied).toEqual([]);
        expect(checkboxFor(view.container, "Urgent fix").checked).toBe(true);
        await click(buttonNamed(view.container, "Apply selected"));
        await click(buttonNamed(view.container, "Approve P1"));
        expect(applied).toEqual([[{ taskId: "mbp-1", priority: 1 }, { taskId: "mbp-2", priority: 3 }]]);
        await view.unmount();
    });

    test("Cancel and Escape change nothing", async () => {
        const applied: unknown[] = [];
        let cancelled = 0;
        const view = await mount(<TriageDialog unrated={unrated} total={unrated.length} proposals={proposals} disabled={false}
            cancel={() => { cancelled += 1; }} apply={(ratings) => { applied.push(ratings); }} />);
        await click(buttonNamed(view.container, "Cancel"));
        await escape();
        expect(cancelled).toBe(2);
        expect(applied).toEqual([]);
        await view.unmount();
    });

    test("a list shorter than the total says how many it shows", async () => {
        const view = await mount(<TriageDialog unrated={unrated} total={240} proposals={proposals} disabled={false}
            cancel={() => {}} apply={() => {}} />);
        expect(view.container.textContent).toContain("Showing 3 of 240 untriaged tasks.");
        await view.unmount();
    });

    test("an empty list says so and Apply stays disabled", async () => {
        const view = await mount(<TriageDialog unrated={[]} total={0} proposals={[]} disabled={false}
            cancel={() => {}} apply={() => {}} />);
        expect(view.container.textContent).toContain("No unrated tasks.");
        expect(buttonNamed(view.container, "Apply selected").disabled).toBe(true);
        await view.unmount();
    });
});

describe("ApproveButtons", () => {
    test("approve and cancel call their handlers once", async () => {
        let approved = 0;
        let cancelled = 0;
        const view = await mount(<ApproveButtons items={[{ taskId: "mbp-1", title: "Urgent fix", priority: 1 }]}
            disabled={false} cancel={() => { cancelled += 1; }} approve={() => { approved += 1; }} />);
        await click(buttonNamed(view.container, "Approve P1"));
        await click(buttonNamed(view.container, "Cancel"));
        expect(approved).toBe(1);
        expect(cancelled).toBe(1);
        await view.unmount();
    });
});

function laterWrites(calls: string[]): HomeWrites {
    const done = async () => true;
    return {
        busy: false,
        error: undefined,
        status: undefined,
        setMark: done,
        clearMark: async (place, kind, keys) => {
            calls.push(`${place}:${kind}:${keys.join(",")}`);
            return true;
        },
        ratePriorities: done,
    } as unknown as HomeWrites;
}

const w1Card: TodoCard = {
    key: "warning:w1", kind: "stuck", title: "Title w1", reasons: ["Explains w1."], inferred: false,
    lead: "mbp-1", taskIds: ["mbp-1"], moreTasks: 0, strip: null, warningKeys: ["w1"],
};
const snoozedW1: SnoozedCard[] = [{ card: w1Card, until: null }];

const laterTask: LaterTask = { taskId: "mbp-9", title: "Hold task", until: null, waiting: [], moreWaiting: 0 };

function failedWrites(place: HomeWritePlace, message: string): HomeWrites {
    return { ...laterWrites([]), error: { place, message } } as unknown as HomeWrites;
}

async function openHiddenList(view: Mounted) {
    await click(view.container.querySelector(".arc-home-hidden-toggle")!);
}

describe("HiddenList", () => {
    test("shows nothing with no rows", async () => {
        const view = await mount(<HiddenList later={[]} snoozed={[]} writes={laterWrites([])} openTask={() => {}} />);
        expect(view.container.textContent).toBe("");
        expect(view.container.querySelector("button, .arc-home-hidden")).toBeNull();
        await view.unmount();
    });

    test("is closed by default: the count shows and no Restore button does", async () => {
        const view = await mount(<HiddenList later={[laterTask]} snoozed={snoozedW1} writes={laterWrites([])} openTask={() => {}} />);
        const toggle = view.container.querySelector(".arc-home-hidden-toggle")!;
        expect(toggle.textContent).toBe("2 hidden");
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        expect(view.container.querySelectorAll("[data-row-action]").length).toBe(0);
        await view.unmount();
    });

    test("opening shows both rows", async () => {
        const view = await mount(<HiddenList later={[laterTask]} snoozed={snoozedW1} writes={laterWrites([])} openTask={() => {}} />);
        await openHiddenList(view);
        expect(view.container.querySelector(".arc-home-hidden-toggle")?.getAttribute("aria-expanded")).toBe("true");
        expect(view.container.querySelectorAll(".arc-home-hidden-row").length).toBe(2);
        expect(view.container.textContent).toContain("Hold task");
        expect(view.container.textContent).toContain("Title w1");
        await view.unmount();
    });

    test("restores a task and a warning through their own marks", async () => {
        const calls: string[] = [];
        const view = await mount(<HiddenList later={[laterTask]} snoozed={snoozedW1} writes={laterWrites(calls)} openTask={() => {}} />);
        await openHiddenList(view);
        await click(buttonNamed(view.container, "Restore Hold task"));
        await click(buttonNamed(view.container, "Restore Title w1"));
        expect(calls).toEqual(["hidden:task:mbp-9", "hidden:warning:w1"]);
        await view.unmount();
    });

    test("a card says why it was listed, so it differs from a set-aside task with the same title", async () => {
        const sameTask: LaterTask = { ...laterTask, taskId: "mbp-1", title: "Title w1" };
        const view = await mount(<HiddenList later={[sameTask]} snoozed={snoozedW1} writes={laterWrites([])} openTask={() => {}} />);
        await openHiddenList(view);
        const [task, card] = Array.from(view.container.querySelectorAll(".arc-home-hidden-row"));
        expect(task!.textContent).not.toContain("Explains w1.");
        expect(card!.textContent).toContain("Explains w1.");
        const restore = card!.querySelector("button[data-row-action]")!;
        const described = view.container.querySelector(`[id="${restore.getAttribute("aria-describedby")}"]`);
        expect(described?.textContent).toBe("Explains w1.");
        await view.unmount();
    });

    test("a task title opens that task", async () => {
        const opened: string[] = [];
        const view = await mount(<HiddenList later={[laterTask]} snoozed={[]} writes={laterWrites([])}
            openTask={(id) => { opened.push(id); }} />);
        await openHiddenList(view);
        await click(buttonNamed(view.container, "Hold task"));
        expect(opened).toEqual(["mbp-9"]);
        await view.unmount();
    });

    test("25 rows show 20, then Show 5 more adds the rest", async () => {
        const many: LaterTask[] = Array.from({ length: 25 }, (_, index) => ({ ...laterTask, taskId: `mbp-${index}`, title: `Task ${index}` }));
        const view = await mount(<HiddenList later={many} snoozed={[]} writes={laterWrites([])} openTask={() => {}} />);
        await openHiddenList(view);
        expect(view.container.querySelectorAll(".arc-home-hidden-row").length).toBe(20);
        await click(buttonNamed(view.container, "Show 5 more"));
        expect(view.container.querySelectorAll(".arc-home-hidden-row").length).toBe(25);
        await view.unmount();
    });

    test("a failed restore shows its message under the line", async () => {
        const view = await mount(<HiddenList later={[laterTask]} snoozed={[]} writes={failedWrites("hidden", "Could not restore.")} openTask={() => {}} />);
        expect(view.container.querySelector('.arc-home-hidden > [role="alert"]')?.textContent).toBe("Could not restore.");
        expect(view.container.querySelectorAll('[role="alert"]').length).toBe(1);
        await view.unmount();
    });

    test("a failure from another place shows nowhere in the hidden list", async () => {
        const view = await mount(<HiddenList later={[laterTask]} snoozed={[]} writes={failedWrites("warnings", "Could not save.")} openTask={() => {}} />);
        expect(view.container.querySelector('[role="alert"]')).toBeNull();
        await view.unmount();
    });
});
