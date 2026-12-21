import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { act, type ReactElement } from "react";

import { LargestChains } from "../../clients/ui/src/pages/arc/home/LargestChains.tsx";
import type { NamedTask } from "../../packages/arc/src/health/report-types.ts";
import type { HealthRankedChain } from "../../packages/arc/src/health/types.ts";

const noop = () => {};

function chain(tasks: string[], waiting: number, others: string[] = []): HealthRankedChain {
    return { tasks, others, waiting };
}

function named(taskId: string, title: string): NamedTask {
    return { taskId, title, state: "open" };
}

function namedMap(list: NamedTask[]): ReadonlyMap<string, NamedTask> {
    return new Map(list.map((task) => [task.taskId, task]));
}

const tasks = namedMap([
    named("mbp-413", "Add vera session wait"),
    named("mbp-414", "Session wait timeout"),
    named("mbp-490", "Models data 1 of 5"),
    named("mbp-491", "Models data 2 of 5"),
    named("mbp-340", "Agent keys readable from bash"),
    named("mbp-341", "Keys file mode"),
]);

const largest = [
    chain(["mbp-413", "mbp-414", "mbp-415", "mbp-416", "mbp-417"], 4),
    chain(["mbp-490", "mbp-491"], 4),
    chain(["mbp-340", "mbp-341"], 2),
];

function markup(chains: readonly HealthRankedChain[], known: ReadonlyMap<string, NamedTask> = tasks): string {
    return renderToStaticMarkup(<LargestChains chains={chains} tasks={known} openTask={noop} />);
}

// Mounts the element in happy-dom and runs the check against the rendered container.
async function withDom(element: ReactElement, check: (container: HTMLElement, render: (next: ReactElement) => Promise<void>) => Promise<void>) {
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
    const render = async (next: ReactElement) => { await act(async () => { root.render(next); }); };
    try {
        await render(element);
        await check(container as unknown as HTMLElement, render);
    } finally {
        await act(async () => { root.unmount(); });
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

function buttonWithText(container: HTMLElement, text: string): HTMLButtonElement {
    const found = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes(text));
    if (found === undefined) throw new Error(`no button with text ${text}`);
    return found;
}

describe("largest chains order and heading", () => {
    test("rows keep the order the report gives, largest first", () => {
        const html = markup(largest);
        const first = html.indexOf("Add vera session wait");
        const second = html.indexOf("Models data 1 of 5");
        const third = html.indexOf("Agent keys readable from bash");
        expect(first).toBeGreaterThan(-1);
        expect(second).toBeGreaterThan(first);
        expect(third).toBeGreaterThan(second);
    });

    test("the group heading says Largest chains and Recorded in Arc", () => {
        const html = markup(largest);
        expect(html).toContain("Largest chains");
        expect(html).toContain("Recorded in Arc");
        expect(html).not.toContain("downstream");
    });

    test("no chains renders nothing", () => {
        expect(markup([])).toBe("");
    });
});

describe("largest chains rows", () => {
    test("each row shows the first task's title with its mono id", () => {
        const html = markup(largest);
        expect(html).toContain('<span class="arc-home-step-id">mbp-413</span>');
        expect(html).toContain("Models data 1 of 5");
    });

    test("the waiting count reads as tasks waiting, singular for one", () => {
        const html = markup([chain(["mbp-1", "mbp-2"], 2), chain(["mbp-3", "mbp-4"], 1)], new Map());
        expect(html).toContain("2 tasks waiting");
        expect(html).toContain("1 task waiting");
    });

    test("bar widths are waiting over the largest waiting in the list", () => {
        const html = markup(largest);
        expect(html).toContain('style="width:100%"');
        expect(html).toContain('style="width:50%"');
        expect(html.match(/width:100%/g)?.length).toBe(2);
    });

    test("the bar is decoration that screen readers skip", () => {
        const html = markup(largest);
        expect(html).toContain('<div class="arc-home-chain-bar" aria-hidden="true">');
    });

    test("a list where nothing waits draws no bar wider than zero", () => {
        const html = markup([chain(["mbp-1", "mbp-2"], 0)], namedMap([named("mbp-1", "Idle")]));
        expect(html).toContain('style="width:0%"');
        expect(html).not.toContain("NaN");
    });

    test("over 20 chains show 20 rows and a button for the rest", () => {
        const many = Array.from({ length: 25 }, (_, index) => chain([`mbp-${index}`, `mbp-${index + 100}`], 1));
        const html = markup(many, new Map());
        expect(html.match(/<li>/g)?.length).toBe(20);
        expect(html).toContain("Show 5 more");
    });
});

describe("largest chains disclosure", () => {
    test("the first row starts expanded and the others start collapsed", () => {
        const html = markup(largest);
        const toggles = [...html.matchAll(/aria-expanded="(true|false)"/g)].map((match) => match[1]);
        expect(toggles).toEqual(["true", "false", "false"]);
        expect(html).toContain("Session wait timeout");
        expect(html).not.toContain("Models data 2 of 5");
    });

    test("a collapsed row's steps are not in the page", () => {
        const html = markup(largest);
        expect(html).not.toContain("Keys file mode");
    });

    test("a toggle names the panel it controls", () => {
        const html = markup(largest);
        const controls = [...html.matchAll(/aria-controls="([^"]+)"/g)].map((match) => match[1]);
        expect(controls.length).toBe(3);
        for (const id of controls) expect(html).toContain(`id="${id}"`);
    });

    test("clicking a collapsed row expands it, and clicking again collapses it", async () => {
        await withDom(<LargestChains chains={largest} tasks={tasks} openTask={noop} />, async (container, render) => {
            const second = buttonWithText(container, "Models data 1 of 5");
            expect(second.getAttribute("aria-expanded")).toBe("false");
            await act(async () => { second.click(); });
            expect(second.getAttribute("aria-expanded")).toBe("true");
            expect(container.textContent).toContain("Models data 2 of 5");
            await act(async () => { second.click(); });
            expect(second.getAttribute("aria-expanded")).toBe("false");
            expect(container.textContent).not.toContain("Models data 2 of 5");
            await render(<LargestChains chains={largest} tasks={tasks} openTask={noop} />);
        });
    });

    test("a step button opens its task", async () => {
        const opened: string[] = [];
        await withDom(<LargestChains chains={largest} tasks={tasks} openTask={(id) => opened.push(id)} />, async (container) => {
            await act(async () => { buttonWithText(container, "Session wait timeout").click(); });
            expect(opened).toEqual(["mbp-414"]);
        });
    });
});

describe("also waiting", () => {
    test("lists the off-path ids and the rest as a count", () => {
        const withOthers = [chain(["mbp-1", "mbp-2", "mbp-3"], 7, ["mbp-7", "mbp-9"])];
        const html = markup(withOthers, namedMap([named("mbp-1", "Root")]));
        expect(html).toContain("Also waiting:");
        expect(html).toContain(">mbp-7</button>");
        expect(html).toContain(">mbp-9</button>");
        expect(html).toContain("and 3 more tasks");
    });

    test("with no ids listed, only the count shows", () => {
        const counted = [chain(["mbp-1", "mbp-2"], 5)];
        const html = markup(counted, namedMap([named("mbp-1", "Root")]));
        expect(html).toContain("Also waiting:");
        expect(html).toContain("4 tasks");
    });

    test("nothing extra waits, so no line", () => {
        const html = markup([chain(["mbp-1", "mbp-2"], 1)], namedMap([named("mbp-1", "Root")]));
        expect(html).not.toContain("Also waiting");
    });
});

describe("unknown titles", () => {
    test("a row with no known title shows its id as the name, once", () => {
        const html = markup([chain(["mbp-88", "mbp-89"], 1)], new Map());
        expect(html).toContain(">mbp-88</span>");
        expect(html).not.toContain("undefined");
        expect(html).not.toContain("arc-home-step-title");
    });

    test("steps with unknown titles show their id only", async () => {
        const unknown = [chain(["mbp-88", "mbp-89"], 1)];
        await withDom(<LargestChains chains={unknown} tasks={new Map()} openTask={noop} />, async (container) => {
            expect(container.querySelectorAll(".arc-home-step-title").length).toBe(0);
            expect(container.textContent).toContain("mbp-89");
            expect(container.textContent).not.toContain("undefined");
        });
    });
});
