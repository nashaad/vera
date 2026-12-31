import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { editedLabel, nextLimit, pagePathWithQuery } from "../../clients/ui/src/pagepane/library-cards.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { PageLinksProvider } from "../../clients/ui/src/pagepane/PageLinks.tsx";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { LibraryPage } from "../../clients/ui/src/pages/LibraryPage.tsx";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { LibraryItem, LibraryItemActionRequest, LibraryItemsRequest, ServedPage, ServedPagesAnswer } from "../../clients/ui/src/protocol/bridge.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext } from "../../clients/ui/src/workbench/context.tsx";

const pageServer: ServedPagesAnswer = { ok: true, url: "http://127.0.0.1:8372/", pages: [
    { extensionId: "art", pageId: "artifacts", label: "Artifacts", path: "/x/art/artifacts", pane: true, place: "library", shipped: true,
        library: { items: "items", delete: "delete", star: "star" } },
    { extensionId: "wb", pageId: "whiteboard", label: "Whiteboard", path: "/x/wb/whiteboard", pane: true, preferredArea: "center", place: "library", shipped: true,
        library: { items: "items", delete: "delete", star: "star", new: { label: "Drawing", query: { new: "1" } } } },
    { extensionId: "old", pageId: "plain", label: "Plain", path: "/x/old/plain", pane: true, place: "library", shipped: true },
] };
const kinds = pageKinds(pageServer.pages);
const none = new Set<string>();

function item(extensionId: string, id: string, extra: Partial<LibraryItem> = {}): LibraryItem {
    return { extensionId, pageId: extensionId === "art" ? "artifacts" : "whiteboard", id, title: `Item ${id}`, updatedAt: new Date().toISOString(), query: { id }, ...extra };
}

function Shell({ capture, answer }: { readonly capture: (controller: LayoutController) => void; readonly answer: ServedPagesAnswer }) {
    const controller = useLayout(none, kinds);
    capture(controller);
    const { loaded, layout, workbench, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, dispatch, run, commands } = controller;
    if (!loaded) return null;
    return <RouterProvider commands={commands} loaded={loaded} workbench={workbench} restoredSessionId={restoredSessionId}
        dispatchWorkbench={dispatchWorkbench} getWorkbench={getWorkbench} proposeWorkbench={proposeWorkbench}>
        <WorkbenchContext.Provider value={{ layout, dispatch, run, hidden: none, openMenu: () => {} }}>
            <PageLinksProvider pageServer={answer}>
                <ViewEnvContext.Provider value={{ connection: { phase: "starting" } } as ViewEnvironment}>
                    <LibraryPage />
                </ViewEnvContext.Provider>
            </PageLinksProvider>
        </WorkbenchContext.Provider>
    </RouterProvider>;
}

interface Fake {
    reads: LibraryItemsRequest[];
    actions: LibraryItemActionRequest[];
    store: LibraryItem[];
    failActions: boolean;
    // With failActions, apply the change anyway, as a timed-out request may.
    applyThenFail: boolean;
    failed: { extensionId: string; pageId: string }[];
}

type SetPages = (pages: readonly ServedPage[]) => Promise<void>;

async function withLibrary(fake: Fake, run: (container: HTMLElement, controller: () => LayoutController, setPages: SetPages) => Promise<void>) {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
        CustomEvent: window.CustomEvent, getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", { value: {
        centerTabs: { max: 8, projectMax: 1 },
        loadLayout: async () => undefined,
        saveLayout: () => {},
        loadPins: async () => ({ sessions: [], projects: [], pages: [] }),
        onEvent: () => () => {},
        readLibraryPreview: async () => '<svg viewBox="0 0 10 10"><rect x="1" y="1" width="4" height="4"/><script>x()</script></svg>',
        readLibraryItems: async (request: LibraryItemsRequest) => {
            fake.reads.push(request);
            let rows = fake.store;
            if (request.page !== undefined) rows = rows.filter((row) => `${row.extensionId}/${row.pageId}` === request.page);
            if (request.starred === true) rows = rows.filter((row) => row.starred === true);
            return { ok: true, url: "http://127.0.0.1:8372/", items: rows.slice(0, request.limit), total: rows.length, failed: fake.failed };
        },
        libraryItemAction: async (request: LibraryItemActionRequest) => {
            fake.actions.push(request);
            if (fake.failActions && !fake.applyThenFail) return { ok: false, error: "no" };
            if (request.action === "delete") fake.store = fake.store.filter((row) => row.id !== request.id);
            else fake.store = fake.store.map((row) => (row.id === request.id ? { ...row, starred: request.action === "star" } : row));
            return fake.failActions ? { ok: false, error: "timed out" } : { ok: true };
        },
    } });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    let root: Root | undefined;
    let controller!: LayoutController;
    const shell = (answer: ServedPagesAnswer) => <Shell capture={(next) => { controller = next; }} answer={answer} />;
    const setPages: SetPages = async (pages) => {
        await act(async () => { root!.render(shell({ ...pageServer, pages })); });
        await act(async () => {});
    };
    try {
        root = createRoot(container as unknown as HTMLElement);
        await act(async () => { root!.render(shell(pageServer)); });
        await act(async () => {});
        await run(container as unknown as HTMLElement, () => controller, setPages);
    } finally {
        await act(async () => { root?.unmount(); });
        pageTabs.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

const fresh = (store: LibraryItem[]): Fake => ({ reads: [], actions: [], store, failActions: false, applyThenFail: false, failed: [] });
const click = async (element: Element | null) => { expect(element).not.toBeNull(); await act(async () => { (element as HTMLElement).click(); }); await act(async () => {}); };
const text = (container: HTMLElement) => container.textContent ?? "";

test("@core library helpers format ages, addresses, preview urls and limits", () => {
    const now = Date.parse("2026-12-21T12:00:00Z");
    expect(editedLabel("2026-12-21T11:55:00Z", now)).toBe("Edited 5m ago");
    expect(editedLabel("2026-12-19T12:00:00Z", now)).toBe("Edited 2d ago");
    expect(pagePathWithQuery("/x/a/b", { id: "1" })).toBe("/x/a/b?id=1");
    expect(pagePathWithQuery("/x/a/b", {})).toBe("/x/a/b");
    expect([48, 96].map(nextLimit)).toEqual([96, 96]);
});

test("@core library tabs request their page, starred reads, and the tile row follows the tab", async () => {
    const fake = fresh([item("art", "a1"), item("wb", "w1", { starred: true })]);
    await withLibrary(fake, async (container) => {
        expect(fake.reads[0]).toEqual({ limit: 48 });
        expect([...container.querySelectorAll("[data-library-tab]")].map((tab) => tab.textContent)).toEqual(["Recents", "Starred", "Artifacts", "Whiteboard", "Plain"]);
        expect(container.querySelector("[data-library-new-page]")).not.toBeNull();
        await click(container.querySelector('[data-library-tab="starred"]'));
        expect(fake.reads.at(-1)).toEqual({ limit: 48, starred: true });
        expect(container.querySelectorAll("[data-library-item]")).toHaveLength(1);
        await click(container.querySelector('[data-library-tab="art/artifacts"]'));
        expect(fake.reads.at(-1)).toEqual({ limit: 48, page: "art/artifacts" });
        expect(container.querySelector("[data-library-new]")).toBeNull();
        expect(text(container)).toContain("Edited");
        expect(text(container)).not.toContain("Artifacts ·");
        await click(container.querySelector('[data-library-tab="wb/whiteboard"]'));
        expect(container.querySelector("[data-library-new-page]")).not.toBeNull();
        await click(container.querySelector('[data-library-tab="art/artifacts"]'));
        expect(container.querySelector('[data-library-open-page="/x/art/artifacts"]')).not.toBeNull();
        await click(container.querySelector('[data-library-tab="old/plain"]'));
        expect(container.querySelector('[data-library-page="/x/old/plain"]')).not.toBeNull();
    });
});

test("@core library shows more in steps of 48 up to a cap of 96", async () => {
    const fake = fresh(Array.from({ length: 300 }, (_, index) => item("art", `a${index}`)));
    await withLibrary(fake, async (container) => {
        expect(container.querySelectorAll("[data-library-item]")).toHaveLength(48);
        for (const expected of [96]) {
            await click(container.querySelector("[data-library-more-items]"));
            expect(fake.reads.at(-1)?.limit).toBe(expected);
            expect(container.querySelectorAll("[data-library-item]")).toHaveLength(expected);
        }
        expect(container.querySelector("[data-library-more-items]")).toBeNull();
        expect(container.querySelector("[data-library-cap]")?.textContent).toBe("Showing the newest 96");
    });
});

test("@core library star and unstar update in place and unstarring on Starred removes the card", async () => {
    const fake = fresh([item("art", "a1"), item("art", "a2", { starred: true })]);
    await withLibrary(fake, async (container) => {
        const star = (id: string) => container.querySelector(`[data-library-item="art/artifacts:${id}"] [data-library-star]`);
        await click(star("a1"));
        expect(fake.actions.at(-1)).toEqual({ page: "art/artifacts", id: "a1", action: "star" });
        expect(star("a1")?.getAttribute("aria-pressed")).toBe("true");
        await click(star("a1"));
        expect(fake.actions.at(-1)?.action).toBe("unstar");
        expect(star("a1")?.getAttribute("aria-pressed")).toBe("false");
        await click(container.querySelector('[data-library-tab="starred"]'));
        await click(star("a2"));
        expect(container.querySelectorAll("[data-library-item]")).toHaveLength(0);
        expect(text(container)).toContain("Nothing starred yet.");
    });
});

test("@core library delete asks first, cancel keeps the card, confirm removes it, failure shows an inline error", async () => {
    const fake = fresh([item("art", "a1"), item("art", "a2")]);
    await withLibrary(fake, async (container) => {
        const card = (id: string) => container.querySelector(`[data-library-item="art/artifacts:${id}"]`)!;
        await click(card("a1").querySelector("[data-library-more]"));
        await click(card("a1").querySelector("[data-library-delete]"));
        expect(text(container)).toContain('"Item a1" will be deleted. This can\'t be undone.');
        const cancel = [...container.querySelectorAll("button")].find((button) => button.textContent === "Cancel");
        await click(cancel ?? null);
        expect(fake.actions).toHaveLength(0);
        expect(container.querySelectorAll("[data-library-item]")).toHaveLength(2);
        fake.failActions = true;
        await click(card("a1").querySelector("[data-library-more]"));
        await click(card("a1").querySelector("[data-library-delete]"));
        await click(container.querySelector("[data-library-confirm-delete]"));
        expect(card("a1").querySelector("[data-library-error]")?.textContent).toBe("Couldn't delete this.");
        fake.failActions = false;
        await click(card("a1").querySelector("[data-library-more]"));
        await click(card("a1").querySelector("[data-library-delete]"));
        await click(container.querySelector("[data-library-confirm-delete]"));
        expect(container.querySelectorAll("[data-library-item]")).toHaveLength(1);
        expect(fake.actions.at(-1)).toEqual({ page: "art/artifacts", id: "a1", action: "delete" });
    });
});

test("@core library previews are drawn shapes, an excerpt or the page icon", async () => {
    const fake = fresh([item("art", "a1", { previewPath: "/x/art/preview/a1.png" }), item("art", "a2", { excerpt: "Hello there" }), item("art", "a3")]);
    await withLibrary(fake, async (container) => {
        const drawing = container.querySelector('[data-library-item="art/artifacts:a1"] [data-library-preview="image"] svg');
        expect(drawing?.querySelector("rect")?.getAttribute("width")).toBe("4");
        expect(drawing?.querySelector("script")).toBeNull();
        expect(container.querySelector('[data-library-item="art/artifacts:a2"] [data-library-preview="excerpt"] .library-sheet-body')?.textContent).toBe("Hello there");
        const third = container.querySelector('[data-library-item="art/artifacts:a3"]')!;
        expect(third.querySelector('[data-library-preview="image"]')).toBeNull();
        expect(third.querySelector("svg")).not.toBeNull();
    });
});

test("@core library shows empty and failed states, and a card opens its item in the page's area", async () => {
    const empty = fresh([]);
    empty.failed = [{ extensionId: "wb", pageId: "whiteboard" }];
    await withLibrary(empty, async (container) => {
        expect(text(container)).toContain("Nothing in your Library yet.");
        expect(text(container)).toContain("Couldn't load Whiteboard.");
        const before = empty.reads.length;
        await click([...container.querySelectorAll("button")].find((button) => button.textContent === "Retry") ?? null);
        expect(empty.reads.length).toBe(before + 1);
        await click(container.querySelector('[data-library-tab="art/artifacts"]'));
        expect(text(container)).toContain("No Artifacts items yet.");
    });
    const fake = fresh([item("wb", "w1")]);
    await withLibrary(fake, async (container, controller) => {
        await click(container.querySelector('[data-library-item="wb/whiteboard:w1"] .library-card'));
        const center = controller().workbench.layout.panes.center;
        expect(center.tabs.map((tab) => tab.container)).toContain("page:/x/wb/whiteboard");
    });
});

test("@core library falls back to Recents when the open page tab goes away", async () => {
    const fake = fresh([item("art", "a1"), item("wb", "w1")]);
    await withLibrary(fake, async (container, _controller, setPages) => {
        await click(container.querySelector('[data-library-tab="art/artifacts"]'));
        expect(fake.reads.at(-1)).toEqual({ limit: 48, page: "art/artifacts" });
        await setPages(pageServer.pages.filter((page) => page.extensionId !== "art"));
        expect(container.querySelector('[data-library-tab="art/artifacts"]')).toBeNull();
        expect(container.querySelector('[data-library-tab="recents"]')?.getAttribute("aria-selected")).toBe("true");
        expect(fake.reads.at(-1)).toEqual({ limit: 48 });
        expect(container.querySelectorAll("[data-library-item]")).toHaveLength(2);
    });
});

test("@core library reads the list again after a failed delete or star, so an item removed anyway is gone", async () => {
    const fake = fresh([item("art", "a1"), item("art", "a2")]);
    fake.failActions = true;
    fake.applyThenFail = true;
    await withLibrary(fake, async (container) => {
        const before = fake.reads.length;
        await click(container.querySelector('[data-library-item="art/artifacts:a1"] [data-library-more]'));
        await click(container.querySelector('[data-library-item="art/artifacts:a1"] [data-library-delete]'));
        await click(container.querySelector("[data-library-confirm-delete]"));
        expect(fake.actions.at(-1)).toEqual({ page: "art/artifacts", id: "a1", action: "delete" });
        expect(fake.reads.length).toBe(before + 1);
        expect(container.querySelector('[data-library-item="art/artifacts:a1"]')).toBeNull();
        expect(container.querySelector('[data-library-item="art/artifacts:a2"]')).not.toBeNull();

        fake.applyThenFail = false;
        const starBefore = fake.reads.length;
        await click(container.querySelector('[data-library-item="art/artifacts:a2"] [data-library-star]'));
        expect(fake.reads.length).toBe(starBefore + 1);
        expect(container.querySelector('[data-library-item="art/artifacts:a2"] [data-library-error]')?.textContent).toBe("Couldn't change the star.");
    });
});
