import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useSyncExternalStore } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
    ArcBoard,
    ArcBoardPagination,
    anchorDelta,
    reconcileObservedColumns,
    recordBoardIntersections,
    visibleColumns,
} from "../../clients/ui/src/pages/arc/ArcBoard.tsx";
import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import { ArcBoardController, type ArcBoardState } from "../../clients/ui/src/pages/arc/board-controller.ts";
import { ArcPageController, type ArcPageClock, type ArcPageState, type ArcPageVisibility } from "../../clients/ui/src/pages/arc/page-controller.ts";
import { ArcRequestBudget } from "../../clients/ui/src/pages/arc/request-budget.ts";
interface Item {
    id: string;
    title: string;
}
type Board = ArcBoardController<string, Item, string, string>;
function page(state: Partial<ArcPageState<Item, string>>): ArcPageController<Item, string> {
    const value: ArcPageState<Item, string> = {
        query: "",
        cursor: null,
        page: null,
        pageCursor: null,
        backCount: 0,
        loading: false,
        stale: false,
        error: null,
        ...state,
    };
    return { getState: () => value, subscribe: () => () => { } } as unknown as ArcPageController<Item, string>;
}
function render(state: Partial<ArcBoardState<string, Item, string>>): string {
    const value: ArcBoardState<string, Item, string> = {
        columns: [],
        nextCursor: null,
        anchor: null,
        loaded: false,
        loading: false,
        stale: false,
        error: null,
        ...state,
    };
    const controller = { getState: () => value, subscribe: () => () => { } } as unknown as Board;
    return renderToStaticMarkup(
        <ArcBoard
            controller={controller}
            itemKey={(item) => item.id}
            groupKey={(key) => key}
            groupLabel={(key) => key}
            renderCard={(item) => item.title}
        />,
    );
}
class Clock implements ArcPageClock {
    setInterval(): unknown {
        return 1;
    }
    clearInterval(): void { }
    setTimeout(): unknown {
        return 1;
    }
    clearTimeout(): void { }
}
const visibility: ArcPageVisibility = { isVisible: () => true, subscribe: () => () => { } };
async function flush(): Promise<void> {
    for (let i = 0; i < 40; i++)
        await Promise.resolve();
}
describe("Arc board view", () => {
    test("@core reports only intersecting columns and preserves the leftmost offset", () => {
        const result = visibleColumns([
            { key: "a", left: -100, right: 0 },
            { key: "b", left: 0, right: 100 },
            { key: "c", left: 110, right: 210 },
            { key: "d", left: 220, right: 320 },
        ], 30, 200);
        expect(result).toEqual({ keys: ["b", "c"], anchor: { key: "b", offset: -30 } });
        expect(anchorDelta(result.anchor, [{ key: "c", left: 0 }, { key: "b", left: 110 }], 30)).toBe(110);
        expect(anchorDelta(result.anchor, [{ key: "c", left: 0 }], 30)).toBe(0);
    });
    test("@core one observer tracks changed columns and ignores removed entries", () => {
        const calls: string[] = [];
        const observer = {
            observe: (element: string) => { calls.push(`observe:${element}`); },
            unobserve: (element: string) => { calls.push(`unobserve:${element}`); },
        };
        const observed = new Set<string>();
        const intersecting = new Set<string>();
        reconcileObservedColumns(observer, observed, intersecting, new Set(["a", "b"]));
        recordBoardIntersections([
            { target: "a", isIntersecting: true },
            { target: "b", isIntersecting: false },
        ], observed, intersecting);
        expect([...intersecting]).toEqual(["a"]);
        reconcileObservedColumns(observer, observed, intersecting, new Set(["b", "c"]));
        recordBoardIntersections([
            { target: "a", isIntersecting: true },
            { target: "b", isIntersecting: true },
            { target: "c", isIntersecting: false },
        ], observed, intersecting);
        expect(calls).toEqual(["observe:a", "observe:b", "unobserve:a", "observe:c"]);
        expect([...intersecting]).toEqual(["b"]);
    });

    test("@core renders counts, supplied page and pagination availability", () => {
        const html = render({
            columns: [{
                key: "Ready",
                count: 37,
                controller: page({
                    page: { items: [{ id: "1", title: "A card" }], nextCursor: "next" },
                    backCount: 1,
                }),
            }],
        });
        expect(html).toContain("Ready <span>37</span>");
        expect(html).toContain("A card");
        expect(html).toContain('aria-label="Ready pages"');
        expect(html).not.toContain("disabled");
    });
    test("task pagination is hidden only for a loaded single page", () => {
        const controller = page({ page: { items: [], nextCursor: null } });
        const state = controller.getState();
        const markup = (value: ArcPageState<Item, string>, hideSinglePage = true) => renderToStaticMarkup(
            <ArcBoardPagination controller={controller} label="Tasks" state={value} hideSinglePage={hideSinglePage} />,
        );
        expect(markup(state)).toBe("");
        expect(markup(state, false)).not.toBe("");
        expect(markup({ ...state, page: null })).not.toBe("");
        expect(markup({ ...state, backCount: 1 })).not.toBe("");
        expect(markup({ ...state, page: { items: [], nextCursor: "next" } })).not.toBe("");
    });
    test("@core a column's buttons page only that column", async () => {
        const calls: string[] = [];
        const controller = new ArcBoardController<string, Item, string, string>({
            filter: "all",
            clock: new Clock(),
            visibility,
            budget: new ArcRequestBudget(),
            count: async () => ({
                groups: [{ key: "a", count: 2 }, { key: "b", count: 2 }],
                nextCursor: null
            }),
            list: async ({ query, cursor }) => {
                calls.push(`${query}:${cursor}`);
                return {
                    items: [{ id: `${query}:${cursor}`, title: query }],
                    nextCursor: cursor === null ? "next" : null
                };
            },
            groupQuery: (_filter, key) => key,
            samePage: () => false,
            sameError: Object.is,
        });
        controller.start();
        await flush();
        controller.setVisible(["a", "b"], { key: "a" });
        await flush();
        const first = controller.getState().columns[0]!.controller!;
        const second = controller.getState().columns[1]!.controller!;
        expect(calls).toEqual(["a:null", "b:null"]);
        expect(first.getState().backCount).toBe(0);
        first.next();
        await flush();
        expect(calls).toEqual(["a:null", "b:null", "a:next"]);
        expect(second.getState().cursor).toBeNull();
        expect(first.getState().backCount).toBe(1);
        first.previous();
        await flush();
        expect(calls).toEqual(["a:null", "b:null", "a:next", "a:null"]);
        controller.dispose();
    });
    test("paging restores its control or list and does not steal moved focus", async () => {
        const window = new Window();
        const saved = new Map<string, PropertyDescriptor | undefined>();
        const globals: Record<string, unknown> = {
            window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement,
            Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true,
        };
        for (const [key, value] of Object.entries(globals)) {
            saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        let release: ((page: { items: Item[]; nextCursor: string | null }) => void) | undefined;
        let firstHasNext = true;
        const controller = new ArcPageController<Item, string>({
            query: "all", clock: new Clock(), visibility, budget: new ArcRequestBudget(),
            fetch: async ({ cursor }) => cursor === null
                ? { items: [{ id: "a", title: "A" }], nextCursor: firstHasNext ? "next" : null }
                : new Promise((resolve) => { release = resolve; }),
            samePage: () => false, sameError: Object.is,
        });
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        function Fixture() {
            const state = useSyncExternalStore((notify) => controller.subscribe(notify), () => controller.getState());
            return <main className="arc-page">
                <div data-arc-pagination-target tabIndex={-1}>List</div>
                <ArcBoardPagination controller={controller} label="Tasks" state={state} hideSinglePage />
                <button>Other</button>
            </main>;
        }
        const button = (label: string) => Array.from(container.querySelectorAll("button")).find((item) => item.textContent === label)!;
        const complete = async (nextCursor: string | null) => {
            await act(async () => { release!({ items: [{ id: "b", title: "B" }], nextCursor }); await flush(); });
        };
        try {
            controller.start();
            await flush();
            await act(async () => { root.render(<ArcDesktopProvider><Fixture /></ArcDesktopProvider>); });
            await act(async () => { button("Next").focus(); button("Next").click(); await flush(); });
            await complete("more");
            expect(window.document.activeElement).toBe(button("Next"));
            await act(async () => { button("Next").click(); await flush(); });
            await complete(null);
            expect(window.document.activeElement).toBe(container.querySelector("[data-arc-pagination-target]"));
            await act(async () => { button("Back").focus(); button("Back").click(); await flush(); });
            await complete("more");
            expect(window.document.activeElement).toBe(button("Back"));
            await act(async () => { button("Next").focus(); button("Next").click(); await flush(); });
            button("Other").focus();
            await complete(null);
            expect(window.document.activeElement).toBe(button("Other"));
            await act(async () => { button("Back").focus(); button("Back").click(); await flush(); });
            await complete("more");
            firstHasNext = false;
            await act(async () => { button("Back").click(); await flush(); });
            expect(button("Back")).toBeUndefined();
            expect(window.document.activeElement).toBe(container.querySelector("[data-arc-pagination-target]"));
        } finally {
            await act(async () => { root.unmount(); });
            controller.dispose();
            await window.happyDOM.close();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        }
    });
    test("removed focused columns select a neighboring heading without reclaiming moved focus", async () => {
        const window = new Window();
        const saved = new Map<string, PropertyDescriptor | undefined>();
        const globals: Record<string, unknown> = {
            window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement,
            Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true,
            IntersectionObserver: undefined, ResizeObserver: undefined,
            requestAnimationFrame: window.requestAnimationFrame.bind(window),
            cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        };
        for (const [key, value] of Object.entries(globals)) {
            saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        let groups = ["a", "b", "c"];
        const controller = new ArcBoardController<string, Item, string, string>({
            filter: "all", clock: new Clock(), visibility, budget: new ArcRequestBudget(),
            count: async () => ({ groups: groups.map((key) => ({ key, count: 1 })), nextCursor: null }),
            list: async ({ query }) => ({ items: [{ id: query, title: `Card ${query}` }], nextCursor: null }),
            groupQuery: (_filter, key) => key, samePage: () => false, sameError: Object.is,
        });
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        const heading = (key: string) => container.querySelector<HTMLElement>(`section[aria-label="${key}"] h3`)!;
        try {
            await act(async () => {
                root.render(<><button>Other</button><ArcBoard controller={controller} itemKey={(item) => item.id} groupKey={(key) => key}
                    groupLabel={(key) => key} renderCard={(item) => <button>{item.title}</button>} hideSinglePage /></>);
                await flush();
            });
            await act(async () => { controller.setVisible(["a", "b", "c"], null); await flush(); });
            const card = container.querySelector<HTMLElement>('section[aria-label="b"] .arc-items button')!;
            expect(card?.textContent).toBe("Card b");
            await act(async () => { card.focus(); groups = ["a", "c"]; controller.refresh(); await flush(); });
            expect(window.document.activeElement).toBe(heading("c"));
            await act(async () => { heading("c").focus(); groups = ["a"]; controller.refresh(); await flush(); });
            expect(window.document.activeElement).toBe(heading("a"));
            await act(async () => { heading("a").focus(); container.querySelector("button")!.focus(); groups = []; controller.refresh(); await flush(); });
            expect(window.document.activeElement).toBe(container.querySelector("button"));
        } finally {
            await act(async () => { root.unmount(); });
            controller.dispose();
            await window.happyDOM.close();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        }
    });
    test("offscreen headings focus and load only visible cards in either direction", async () => {
        const window = new Window();
        window.happyDOM.setWindowSize({ width: 720, height: 800 });
        const saved = new Map<string, PropertyDescriptor | undefined>();
        const globals: Record<string, unknown> = {
            window, document: window.document, navigator: window.navigator,
            HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
            IS_REACT_ACT_ENVIRONMENT: true, IntersectionObserver: undefined, ResizeObserver: undefined,
            requestAnimationFrame: window.requestAnimationFrame.bind(window),
            cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        };
        for (const [key, value] of Object.entries(globals)) {
            saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        // Every Window shares these prototypes, so a stub left here reaches later test files.
        const elementPrototype = window.HTMLElement.prototype;
        const savedElement = new Map(["clientWidth", "getBoundingClientRect", "scrollIntoView"]
            .map((key) => [key, Object.getOwnPropertyDescriptor(elementPrototype, key)] as const));
        Object.defineProperty(elementPrototype, "clientWidth", { configurable: true, get() { return 100; } });
        const rect = (left: number, right: number) => ({ x: left, y: 0, left, right, top: 0, bottom: 100, width: right - left, height: 100, toJSON: () => ({}) });
        elementPrototype.getBoundingClientRect = function () {
            const element = this as unknown as HTMLElement;
            if (element.classList.contains("arc-board")) return rect(0, 100);
            if (element.classList.contains("arc-group")) {
                const board = element.parentElement!;
                const index = Array.from(board.children).indexOf(element);
                return rect(index * 100 - board.scrollLeft, (index + 1) * 100 - board.scrollLeft);
            }
            return rect(0, 100);
        };
        elementPrototype.scrollIntoView = function () {
            const group = (this as unknown as HTMLElement).closest(".arc-group")!;
            const board = group.parentElement!;
            const target = Array.from(board.children).indexOf(group) * 100;
            board.scrollLeft = target + (board.scrollLeft > target ? 21 : -9);
        };
        const calls: string[] = [];
        let releaseA: (() => void) | undefined;
        let releaseB: (() => void) | undefined;
        const controller = new ArcBoardController<string, Item, string, string>({
            filter: "all", clock: new Clock(), visibility, budget: new ArcRequestBudget(),
            count: async () => ({ groups: ["a", "b", "c"].map((key) => ({ key, count: 1 })), nextCursor: null }),
            list: async ({ query }) => {
                calls.push(query);
                if (query === "a" && calls.filter((value) => value === "a").length === 2) {
                    await new Promise<void>((resolve) => { releaseA = resolve; });
                }
                if (query === "b") await new Promise<void>((resolve) => { releaseB = resolve; });
                return { items: [{ id: query, title: `Card ${query}` }], nextCursor: null };
            },
            groupQuery: (_filter, key) => key, samePage: () => false, sameError: Object.is,
        });
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        try {
            await act(async () => {
                root.render(<ArcBoard controller={controller} itemKey={(item) => item.id} groupKey={(key) => key}
                    groupLabel={(key) => key} renderCard={(item) => <button>{item.title}</button>} hideSinglePage />);
                await flush();
            });
            const headings = () => Array.from(container.querySelectorAll<HTMLElement>(".arc-board-heading"));
            const tab = async (reverse = false) => {
                const elements = Array.from(container.querySelectorAll<HTMLElement>('[tabindex="0"], button:not(:disabled)'));
                const index = elements.indexOf(window.document.activeElement as unknown as HTMLElement);
                await act(async () => {
                    elements[index + (reverse ? -1 : 1)]!.focus();
                    await flush();
                });
            };
            await act(async () => { headings()[0]!.focus(); await flush(); });
            expect(window.document.activeElement).toBe(headings()[0]);
            await tab();
            expect(window.document.activeElement?.textContent).toBe("Card a");
            await tab();
            expect(window.document.activeElement).toBe(headings()[1]);
            expect(container.querySelector<HTMLElement>(".arc-board")!.scrollLeft).toBe(100);
            expect(container.querySelectorAll(".arc-items button")).toHaveLength(0);
            expect(controller.getState().columns.filter((column) => column.controller !== null).map((column) => column.key)).toEqual(["b"]);
            const waitingTab = new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
            await act(async () => { headings()[1]!.dispatchEvent(waitingTab); });
            expect(waitingTab.defaultPrevented).toBe(true);
            expect(window.document.activeElement).toBe(headings()[1]);
            await act(async () => { releaseB!(); await flush(); });
            expect(window.document.activeElement?.textContent).toBe("Card b");
            await tab(true);
            expect(window.document.activeElement).toBe(headings()[1]);
            const reverseTab = new window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
            await act(async () => { headings()[1]!.dispatchEvent(reverseTab); await flush(); });
            expect(reverseTab.defaultPrevented).toBe(true);
            expect(window.document.activeElement).toBe(headings()[0]);
            expect(container.querySelector<HTMLElement>(".arc-board")!.scrollLeft).toBe(0);
            expect(container.querySelectorAll(".arc-items button")).toHaveLength(0);
            expect(controller.getState().columns.filter((column) => column.controller !== null).map((column) => column.key)).toEqual(["a"]);
            await act(async () => { releaseA!(); await flush(); });
            expect(window.document.activeElement?.textContent).toBe("Card a");
            expect(container.querySelectorAll(".arc-items button")).toHaveLength(1);
            expect(calls).toEqual(["a", "b", "a"]);
            await tab();
            await act(async () => { headings()[1]!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })); });
            await act(async () => { headings()[0]!.focus(); await flush(); });
            await act(async () => { releaseB!(); await flush(); });
            expect(window.document.activeElement).toBe(headings()[0]);
        } finally {
            await act(async () => { root.unmount(); });
            controller.dispose();
            await window.happyDOM.close();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
            for (const [key, descriptor] of savedElement) {
                if (descriptor) Object.defineProperty(elementPrototype, key, descriptor);
                else Reflect.deleteProperty(elementPrototype, key);
            }
        }
    });
    test("@core distinguishes loading, stale, errors, empty pages and the group limit", () => {
        expect(render({ loading: true })).toContain("Loading groups");
        expect(render({ stale: true, error: new Error("offline") })).toContain("Groups may be out of date");
        expect(render({ error: new Error("offline") })).toContain("offline");
        expect(render({})).toContain("Groups not loaded");
        expect(render({ loaded: true })).toContain("No groups to show");
        const html = render({
            columns: [{
                key: "Ready",
                count: 0,
                controller: page({
                    page: { items: [], nextCursor: null },
                    stale: true,
                    error: "offline",
                }),
            }],
        });
        expect(html).toContain("Items may be out of date");
        expect(html).toContain("Items could not be loaded: offline");
        expect(html).toContain("No items on this page");
        expect(html).toContain("disabled");
        const columns = Array.from({ length: 200 }, (_, index) => ({ key: String(index), count: 0, controller: null }));
        expect(render({ columns, nextCursor: "more" })).toContain("Only the first 200 groups are shown");
        expect(render({ columns })).not.toContain("Only the first");
    });
});
