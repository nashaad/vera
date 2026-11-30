import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { ArcBoard } from "../../clients/ui/src/pages/arc/ArcBoard.tsx";
import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import type { ArcBoardController } from "../../clients/ui/src/pages/arc/board-controller.ts";
import type { ArcPageController, ArcPageState } from "../../clients/ui/src/pages/arc/page-controller.ts";

interface Item {
    id: string;
}

test("mounted board paging restores focus and respects moved focus", async () => {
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
    let state: ArcPageState<Item, string> = {
        query: "all", cursor: null, page: { items: [{ id: "a" }], nextCursor: "next" },
        pageCursor: null, backCount: 1, loading: false, stale: false, error: null,
    };
    const listeners = new Set<() => void>();
    const update = (changes: Partial<ArcPageState<Item, string>>) => {
        state = { ...state, ...changes };
        for (const listener of listeners) listener();
    };
    const column = {
        getState: () => state,
        subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
        next: () => update({ loading: true }),
        previous: () => update({ loading: true }),
    } as unknown as ArcPageController<Item, string>;
    const boardState = { columns: [{ key: "ready", count: 1, controller: column }], nextCursor: null,
        anchor: null, loaded: true, loading: false, stale: false, error: null };
    const board = {
        getState: () => boardState,
        subscribe: () => () => {}, start: () => {}, stop: () => {}, setVisible: () => {}, nearEnd: () => {},
    } as unknown as ArcBoardController<string, Item, string, string>;
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (direction: string) => container.querySelector(`button[data-page-direction="${direction}"]`)! as unknown as HTMLButtonElement;
    const page = (nextCursor: string | null) => ({ items: [{ id: "a" }], nextCursor });
    const begin = async (direction: string) => {
        await act(async () => { button(direction).focus(); button(direction).click(); });
    };
    const finish = async (changes: Partial<ArcPageState<Item, string>>) => {
        await act(async () => { update({ loading: false, ...changes }); });
    };
    const boardPage = createElement("main", { className: "arc-page" },
        createElement("h1", null, "Tasks"),
        createElement("button", { id: "elsewhere" }, "Elsewhere"),
        createElement(ArcBoard<string, Item, string, string>, {
            controller: board, itemKey: (item) => item.id, groupKey: (key) => key,
            groupLabel: (key) => key, renderCard: (item) => item.id, hideSinglePage: true,
        }),
    );
    try {
        await act(async () => { root.render(boardPage); });
        await begin("next");
        await finish({ page: page("more"), backCount: 2 });
        expect((window.document.activeElement as unknown) === button("next")).toBe(true);
        await begin("back");
        await finish({ page: page("more"), backCount: 1 });
        expect((window.document.activeElement as unknown) === button("back")).toBe(true);
        await begin("next");
        await finish({ page: page(null), backCount: 2 });
        expect((window.document.activeElement as unknown) === button("back")).toBe(true);
        expect(button("back").tabIndex).toBe(0);
        await begin("back");
        await finish({ page: page("next"), backCount: 0 });
        expect((window.document.activeElement as unknown) === button("next")).toBe(true);
        expect(button("next").tabIndex).toBe(0);
        await begin("next");
        await finish({ page: page(null), backCount: 0 });
        expect((window.document.activeElement as unknown) === container.querySelector("h1")).toBe(true);
        await act(async () => { update({ page: page("next"), backCount: 1 }); });
        await begin("next");
        (container.querySelector("#elsewhere") as unknown as HTMLElement).focus();
        await finish({ page: page(null), backCount: 1 });
        expect((window.document.activeElement as unknown) === container.querySelector("#elsewhere")).toBe(true);
        await act(async () => {
            root.render(createElement(ArcDesktopProvider, { children: boardPage }));
            update({ page: page("next"), backCount: 1 });
        });
        await begin("next");
        await finish({ page: page(null), backCount: 1 });
        expect((window.document.activeElement as unknown) === container.querySelector("[data-arc-pagination-target]")).toBe(true);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
