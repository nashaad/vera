import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { defaultLayout, MAX_TABS, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { canOpenTab, resolveLayout, type ResolvedLayout } from "../../clients/ui/src/layout/resolve.ts";
import { currentToasts } from "../../clients/ui/src/overlays/toasts.ts";
import { pageServerLink, splitAddresses } from "../../clients/ui/src/pagepane/links.ts";
import { noticePage, noticeTarget } from "../../clients/ui/src/pagepane/notices.ts";
import { openPageServerAddress } from "../../clients/ui/src/browser/page-server-address.ts";
import { extensionPages, GENERIC_PAGE_KIND, PAGE_KIND_LIMIT, PAGE_TAB_LIMIT, pageKindId, pageKinds, pagePathOfKind, sameKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { openPageServerPath, openListedPage, openPageTab, openPageTabIn, pageTabsFull, type PageHost } from "../../clients/ui/src/pagepane/open.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { PageLinksProvider } from "../../clients/ui/src/pagepane/PageLinks.tsx";
import type { ServedPage, ServedPagesAnswer } from "../../clients/ui/src/protocol/bridge.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { CORE_CONTAINERS, PANE_KINDS, registerCoreContributions, registerPaneKind } from "../../clients/ui/src/registry/core.ts";
import { Markdown } from "../../clients/ui/src/session/Markdown.tsx";
import type { ToolCall, ToolNoticePresentation } from "../../clients/ui/src/session/model.ts";
import { noticeView } from "../../clients/ui/src/session/noticeView.ts";
import { RunLine } from "../../clients/ui/src/session/ToolRuns.tsx";
import { forSave, parseLayout } from "../../clients/ui/src/layout/saved.ts";
import { tabDots } from "../../clients/ui/src/workbench/tabDots.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { initialWorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { ExtensionPage } from "../../clients/ui/src/pages/ExtensionPage.tsx";
import { routeTitle, sameRoute, type ExtensionRoute } from "../../clients/ui/src/pages/routes.ts";
import { renderView } from "../../clients/ui/src/views/registry.tsx";
import { PageFrame } from "../../clients/ui/src/views/PageFrame.tsx";
import { canDropInLocation } from "../../clients/ui/src/workbench/drag.tsx";
import { switcherMenu, tabMenu, viewMenu } from "../../clients/ui/src/commands/menus.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { LayoutStore } from "../../clients/desktop/src/layout-store.ts";

const NEST: ServedPage = { label: "Nests", path: "/x/vera.nests/nests", extensionId: "vera.nests", pane: true };
const PLAIN: ServedPage = { label: "Plain", path: "/x/vera.plain/plain", extensionId: "vera.plain" };
const USAGE: ServedPage = { label: "Usage", path: "/usage" };
const PAGE_SERVER: ServedPagesAnswer = { ok: true, url: "http://127.0.0.1:8372/", pages: [USAGE, NEST, PLAIN] };
const NEST_KIND = pageKindId(NEST.path);
const LINK = { title: "Raid", page: NEST.path, query: { session: "s1", artifact: "raid" } };
const NOTICE_PATH = `${NEST.path}?session=s1&artifact=raid`;

afterEach(() => {
    pageTabs.reset();
    tabDots.reset();
    Reflect.deleteProperty(globalThis, "window");
});

// A layout that re-resolves after every action, the way the window's controller does.
function harness(kinds = pageKinds(PAGE_SERVER.pages), initial: LayoutState = defaultLayout()) {
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    for (const kind of kinds) registerPaneKind(contributions, kind);
    let state: LayoutState = initial;
    const host: PageHost & { layout: ResolvedLayout; state(): LayoutState; contributions: ContributionRegistry } = {
        layout: resolveLayout(state, contributions.snapshot()),
        dispatch: (action: LayoutAction) => {
            state = reduceLayout(state, action, contributions.snapshot());
            host.layout = resolveLayout(state, contributions.snapshot());
        },
        state: () => state,
        contributions,
    };
    return host;
}

const tabsOf = (host: PageHost, kind: string) => host.layout.locations.rightPane.tabs.filter((tab) => tab.container.id === kind);

function fillCenter(host: PageHost): void {
    while (host.layout.paneTotals.center < MAX_TABS) host.dispatch({ type: "openTab", area: "center", container: CORE_CONTAINERS.files });
}

test("@core built-in pages and extension pages with panes become separate page kinds", () => {
    const kinds = pageKinds(PAGE_SERVER.pages);
    expect(kinds).toEqual([
        { id: pageKindId("/usage"), title: "Usage", icon: "page", maxTabs: PAGE_TAB_LIMIT },
        { id: pageKindId("/runs"), title: "Workflow runs", icon: "page", maxTabs: PAGE_TAB_LIMIT },
        { id: NEST_KIND, title: "Nests", icon: "page", maxTabs: PAGE_TAB_LIMIT },
        { id: GENERIC_PAGE_KIND, title: "Page", icon: "page", transientTabs: true },
    ]);
    expect(pageKinds([]).map((kind) => kind.title)).toEqual(["Usage", "Workflow runs", "Page"]);
    expect(pagePathOfKind(NEST_KIND)).toBe(NEST.path);
    expect(pagePathOfKind(CORE_CONTAINERS.browser)).toBeUndefined();
    expect(pageKinds([{ label: "Other", path: "/other", pane: true }])).toHaveLength(3);
});

test("extension page kinds are capped separately from built-in page kinds", () => {
    const many = Array.from({ length: PAGE_KIND_LIMIT + 4 }, (_, index): ServedPage => ({
        label: `Page ${index}`,
        path: `/x/vera.many/p${index}`,
        extensionId: "vera.many",
        pane: true,
    }));
    expect(pageKinds(many)).toHaveLength(PAGE_KIND_LIMIT + 3);
    expect(pageKinds([...many, USAGE])).toHaveLength(PAGE_KIND_LIMIT + 3);
    expect(sameKinds(pageKinds(PAGE_SERVER.pages), pageKinds([...PAGE_SERVER.pages]))).toBe(true);
    expect(sameKinds(pageKinds(PAGE_SERVER.pages), [])).toBe(false);
    expect(sameKinds(pageKinds(PAGE_SERVER.pages), pageKinds([{ ...NEST, label: "Renamed" }]))).toBe(false);
});

test("@core a page kind registers like a core kind and leaves with its remover, and core names none", () => {
    expect(JSON.stringify(PANE_KINDS).toLowerCase()).not.toContain("artifact");
    expect(PANE_KINDS.some((kind) => pagePathOfKind(kind.id) !== undefined)).toBe(false);
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    const remove = registerPaneKind(contributions, pageKinds(PAGE_SERVER.pages).find((kind) => kind.id === NEST_KIND)!);
    const container = contributions.snapshot().containers.find((candidate) => candidate.id === NEST_KIND);
    expect(container).toMatchObject({ title: "Nests", icon: "page", location: "rightPane", maxTabs: PAGE_TAB_LIMIT });
    expect(contributions.keepsTabsOut(NEST_KIND)).toBe(false);
    remove();
    expect(contributions.snapshot().containers.some((candidate) => candidate.id === NEST_KIND)).toBe(false);
});

test("@core a page kind takes tabs up to its limit and is a launcher entry in the right pane", () => {
    const host = harness();
    expect(host.layout.locations.rightPane.all.map((container) => container.id)).toContain(NEST_KIND);
    for (let index = 0; index < PAGE_TAB_LIMIT + 2; index++) host.dispatch({ type: "openTab", container: NEST_KIND });
    expect(tabsOf(host, NEST_KIND)).toHaveLength(PAGE_TAB_LIMIT);
    expect(canOpenTab(host.layout, NEST_KIND)).toBe(false);
});

test("a view of a page kind draws as that page, and other ids still reach the core views", () => {
    expect(renderView(NEST_KIND, { visible: true })).not.toBeNull();
    expect(renderView("page:not-a-page", { visible: true })).toBeNull();
    expect(renderView("core.unknown", { visible: true })).toBeNull();
});

test("@core opening a page path shows it in a new tab of the page's pane, then reuses a tab on the same path", () => {
    const host = harness();
    expect(openPageTab(host, NEST, `${NEST.path}?id=1`)).toBe("opened");
    expect(host.layout.locations.rightPane.visible).toBe(true);
    const [first] = tabsOf(host, NEST_KIND);
    expect(pageTabs.get(first!.id)).toBe(`${NEST.path}?id=1`);
    expect(host.layout.locations.rightPane.activeTab?.id).toBe(first!.id);

    expect(openPageTab(host, NEST, `${NEST.path}?id=2`)).toBe("opened");
    expect(tabsOf(host, NEST_KIND)).toHaveLength(2);
    expect(openPageTab(host, NEST, `${NEST.path}?id=1`)).toBe("shown");
    expect(tabsOf(host, NEST_KIND)).toHaveLength(2);
    expect(host.layout.locations.rightPane.activeTab?.id).toBe(first!.id);
});

test("page requests reuse the same dedicated or generic page across queries, even at capacity", () => {
    for (const page of [NEST, PLAIN]) {
        pageTabs.reset();
        const host = harness();
        const kind = page === NEST ? NEST_KIND : GENERIC_PAGE_KIND;
        expect(openListedPage(host, page, `${page.path}?note=one`)).toBe(true);
        const [tab] = tabsOf(host, kind);
        expect(tab).toBeDefined();
        for (let index = 0; index < MAX_TABS + 2; index++) {
            expect(openListedPage(host, page, `${page.path}?note=${index}`)).toBe(true);
            expect(tabsOf(host, kind)).toHaveLength(1);
            expect(pageTabs.get(tab!.id)).toBe(`${page.path}?note=${index}`);
        }
        while (host.layout.tabTotal < MAX_TABS) host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
        fillCenter(host);
        expect(openListedPage(host, page, `${page.path}?note=full`)).toBe(true);
        expect(tabsOf(host, kind)).toHaveLength(1);
        expect(pageTabs.get(tab!.id)).toBe(`${page.path}?note=full`);
        const other = page === NEST ? PLAIN : NEST;
        expect(openListedPage(host, other, `${other.path}?note=other`)).toBe(false);
        expect(pageTabs.get(tab!.id)).toBe(`${page.path}?note=full`);
    }
});

test("@core a page the center shows is not opened again in the right pane", () => {
    for (const page of [NEST, PLAIN]) {
        pageTabs.reset();
        const host = Object.assign(harness(), { centerPage: `${page.path}?note=one` });
        const kind = page === NEST ? NEST_KIND : GENERIC_PAGE_KIND;
        host.dispatch({ type: "openTab", area: "center", container: kind, tab: "page" });
        pageTabs.show("page", host.centerPage);
        const before = host.layout.tabTotal;
        expect(openPageTab(host, page, `${page.path}?note=one`)).toBe("shown");
        expect(openListedPage(host, page, `${page.path}?note=one`)).toBe(true);
        openPageServerPath(host, page, page.path);
        expect(host.layout.tabTotal).toBe(before);
        expect(openListedPage(host, page, `${page.path}?note=two`)).toBe(true);
        expect(host.layout.tabTotal).toBe(before);
        expect(pageTabs.get("page")).toBe(`${page.path}?note=two`);
    }
});

test("@core a page tab that moved inside its page is found by the address it shows now", () => {
    for (const page of [NEST, PLAIN]) {
        pageTabs.reset();
        const host = harness();
        const kind = page === NEST ? NEST_KIND : GENERIC_PAGE_KIND;
        expect(openPageServerPath(host, page, page.path)).toBeDefined();
        const [tab] = tabsOf(host, kind);
        pageTabs.visit(tab!.id, `${page.path}?id=7`);
        const before = host.layout.tabTotal;
        openPageServerPath(host, page, `${page.path}?id=7`);
        expect(openListedPage(host, page, `${page.path}?id=7`)).toBe(true);
        expect(host.layout.tabTotal).toBe(before);
    }
});

test("@core a page tab that moved is no longer matched by the address it opened with", () => {
    for (const page of [NEST, PLAIN]) {
        pageTabs.reset();
        const host = harness();
        const kind = page === NEST ? NEST_KIND : GENERIC_PAGE_KIND;
        expect(openPageServerPath(host, page, `${page.path}?new=1`)).toBeDefined();
        const [tab] = tabsOf(host, kind);
        pageTabs.visit(tab!.id, `${page.path}?id=7`);
        const before = host.layout.tabTotal;
        openPageServerPath(host, page, `${page.path}?new=1`);
        expect(host.layout.tabTotal).toBe(before + 1);
        expect(pageTabs.place(tab!.id)).toBe(`${page.path}?id=7`);
    }
});

test("@core a moved tab asked for the address it opened with from the other pane opens a new tab in its pane", () => {
    for (const page of [NEST, PLAIN]) {
        pageTabs.reset();
        const host = harness();
        const kind = page === NEST ? NEST_KIND : GENERIC_PAGE_KIND;
        host.dispatch({ type: "openTab", area: "center", container: kind, tab: "page", ...(kind === GENERIC_PAGE_KIND ? { pagePath: page.path } : {}) });
        pageTabs.show("page", `${page.path}?new=1`);
        pageTabs.visit("page", `${page.path}?id=7`);
        const before = host.layout.panes.center.tabs.length;
        openPageServerPath(host, page, `${page.path}?new=1`, "rightPane", "rightPane");
        expect(host.layout.panes.center.tabs).toHaveLength(before + 1);
        expect(host.layout.panes.rightPane.tabs).toHaveLength(0);
        expect(pageTabs.place("page")).toBe(`${page.path}?id=7`);
        expect(pageTabs.get(host.layout.panes.center.activeTab!.id)).toBe(`${page.path}?new=1`);
    }
});

test("pageTabs.show reloads a tab that moved away from the address it is shown again with", () => {
    pageTabs.reset();
    pageTabs.show("tab", "/x/vera.nests/nests?new=1");
    pageTabs.visit("tab", "/x/vera.nests/nests?id=7");
    const reloads = pageTabs.reloadCount("tab");
    pageTabs.show("tab", "/x/vera.nests/nests?new=1");
    expect(pageTabs.reloadCount("tab")).toBe(reloads + 1);
    expect(pageTabs.get("tab")).toBe("/x/vera.nests/nests?new=1");
});

test("@core a page with a tab in one pane is never opened as a new tab in the other pane", () => {
    for (const page of [NEST, PLAIN]) {
        pageTabs.reset();
        const host = harness();
        const kind = page === NEST ? NEST_KIND : GENERIC_PAGE_KIND;
        host.dispatch({ type: "openTab", area: "center", container: kind, tab: "page", ...(kind === GENERIC_PAGE_KIND ? { pagePath: page.path } : {}) });
        pageTabs.show("page", `${page.path}?id=1`);
        const before = host.layout.panes.center.tabs.length;
        expect(host.layout.panes.center.tabs.some((tab) => tab.id === "page")).toBe(true);

        openPageServerPath(host, page, `${page.path}?id=2`, "rightPane", "rightPane");
        expect(host.layout.panes.center.tabs).toHaveLength(before + 1);
        expect(host.layout.panes.rightPane.tabs).toHaveLength(0);
        expect(pageTabs.get("page")).toBe(`${page.path}?id=1`);
        expect(pageTabs.get(host.layout.panes.center.activeTab!.id)).toBe(`${page.path}?id=2`);

        if (page !== NEST) continue;
        expect(openPageTab(host, page, `${page.path}?id=4`, false, "rightPane")).toBe("opened");
        expect(openPageTabIn(host, page, page.path, "rightPane")).toBe("shown");
        expect(host.layout.panes.rightPane.tabs).toHaveLength(0);
        expect(host.layout.panes.center.tabs).toHaveLength(before + 2);
        expect(pageTabs.get("page")).toBe(`${page.path}?id=1`);
    }
});

test("@core a page tab in the center keeps its address when another address of the page is requested with the right pane", () => {
    pageTabs.reset();
    const host = harness();
    host.dispatch({ type: "openTab", area: "center", container: NEST_KIND, tab: "page" });
    pageTabs.show("page", `${NEST.path}?board=1`);
    expect(openPageServerPath(host, NEST, `${NEST.path}?board=2`, "rightPane")).not.toBe("page");
    expect(host.layout.panes.rightPane.tabs).toHaveLength(0);
    const shown = host.layout.panes.center.tabs.map((tab) => pageTabs.get(tab.id)).filter((path) => path !== undefined).sort();
    expect(shown).toEqual([`${NEST.path}?board=1`, `${NEST.path}?board=2`]);
    expect(pageTabs.get(host.layout.panes.center.activeTab!.id)).toBe(`${NEST.path}?board=2`);
});

test("a stale center page route does not hide a page request behind Browser", () => {
    for (const page of [NEST, PLAIN]) {
        for (const action of ["listed", "link"] as const) {
            pageTabs.reset();
            const path = `${page.path}?note=one`;
            const host = Object.assign(harness(), { centerPage: path });
            const kind = page === NEST ? NEST_KIND : GENERIC_PAGE_KIND;
            host.dispatch({ type: "openTab", area: "center", container: kind, tab: "page" });
            pageTabs.show("page", path);
            host.dispatch({ type: "openTab", area: "center", container: CORE_CONTAINERS.browser, tab: "browser" });
            expect(host.layout.panes.center.activeTab?.id).toBe("browser");
            if (action === "listed") expect(openListedPage(host, page, path)).toBe(true);
            else openPageServerPath(host, page, path);
            expect(host.layout.panes.center.activeTab?.id).toBe("page");
            expect(host.layout.panes.center.tabs).toHaveLength(2);
        }
    }
});

test("a page request never navigates its caller's tab", () => {
    for (const page of [NEST, PLAIN]) {
        pageTabs.reset();
        const host = harness();
        const kind = page === NEST ? NEST_KIND : GENERIC_PAGE_KIND;
        const firstPath = `${page.path}?note=first`;
        openPageServerPath(host, page, firstPath);
        const caller = tabsOf(host, kind)[0]!;
        expect(openListedPage(host, page, firstPath, caller.id)).toBe(true);
        expect(openListedPage(host, page, `${page.path}?note=second`, caller.id)).toBe(true);
        const target = tabsOf(host, kind).find((tab) => tab.id !== caller.id)!;
        expect(target).toBeDefined();
        while (host.layout.tabTotal < MAX_TABS) host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
        expect(openListedPage(host, page, `${page.path}?note=third`, caller.id)).toBe(true);
        expect(pageTabs.get(caller.id)).toBe(firstPath);
        expect(pageTabs.get(target.id)).toBe(`${page.path}?note=third`);
    }
});

test("full panes refuse a request whose only matching page tab is its caller", () => {
    const host = harness();
    const firstPath = `${PLAIN.path}?note=first`;
    openPageServerPath(host, PLAIN, firstPath);
    const caller = tabsOf(host, GENERIC_PAGE_KIND)[0]!;
    while (host.layout.tabTotal < MAX_TABS) host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    fillCenter(host);
    expect(openListedPage(host, PLAIN, `${PLAIN.path}?note=second`, caller.id)).toBe(false);
    expect(pageTabs.get(caller.id)).toBe(firstPath);
});

test("at its shared tab limit a page leaves existing tabs unchanged", () => {
    const host = harness();
    for (let index = 0; index < PAGE_TAB_LIMIT; index++) openPageTab(host, NEST, `${NEST.path}?id=${index}`);
    expect(openPageTab(host, NEST, `${NEST.path}?id=new`)).toBe("full");
    const tabs = tabsOf(host, NEST_KIND);
    expect(tabs).toHaveLength(PAGE_TAB_LIMIT);
    expect(pageTabs.get(tabs.at(-1)!.id)).toBe(`${NEST.path}?id=${PAGE_TAB_LIMIT - 1}`);
});

test("opening a page does not reuse its dedicated item tab", () => {
    const initial = { ...defaultLayout(), panes: {
        center: { tabs: [{ id: "item", container: NEST_KIND, item: { type: "notes.note", id: "one" } }], active: "item" },
        rightPane: { tabs: [] },
    } };
    const host = Object.assign(harness(pageKinds(PAGE_SERVER.pages), initial), { centerPage: NEST.path });
    expect(openPageTab(host, NEST, NEST.path)).toBe("opened");
    expect(host.layout.panes.center.tabs[0]?.item).toEqual({ type: "notes.note", id: "one" });
    expect(tabsOf(host, NEST_KIND)).toHaveLength(1);
    expect(pageTabs.get(tabsOf(host, NEST_KIND)[0]!.id)).toBe(NEST.path);
});

test("@core app pages open in their own kinds and non-pane pages open in generic tabs", () => {
    const opened: string[] = [];
    Object.assign(globalThis, { window: { veraDesktop: { openServedPage: (path: string) => void opened.push(path) } } });
    const host = harness();
    openPageServerPath(host, USAGE, `${USAGE.path}?session=s1`);
    expect(tabsOf(host, pageKindId(USAGE.path))).toHaveLength(1);
    expect(pageTabs.get(tabsOf(host, pageKindId(USAGE.path))[0]!.id)).toBe(`${USAGE.path}?session=s1`);

    openPageServerPath(host, NEST, `${NEST.path}?id=7`);
    expect(tabsOf(host, NEST_KIND)).toHaveLength(1);
    expect(tabsOf(host, CORE_CONTAINERS.browser)).toHaveLength(0);

    openPageServerPath(host, PLAIN, PLAIN.path);
    expect(opened).toEqual([]);
    const [generic] = tabsOf(host, GENERIC_PAGE_KIND);
    expect(pageTabs.get(generic!.id)).toBe(PLAIN.path);
    expect(host.layout.locations.rightPane.activeTab?.id).toBe(generic!.id);
    expect(tabsOf(host, NEST_KIND)).toHaveLength(1);
});

test("@core page server addresses route by their resolved path, including unknown paths", () => {
    const opened: string[] = [];
    Object.assign(globalThis, { window: { veraDesktop: { openServedPage: (path: string) => void opened.push(path) } } });
    const host = harness();
    expect(openPageServerAddress(host, PAGE_SERVER, `${PAGE_SERVER.url}usage?session=s1`)).toBe(true);
    const usage = tabsOf(host, pageKindId(USAGE.path))[0];
    expect(usage).toBeDefined();
    expect(pageTabs.get(usage!.id)).toBe("/usage?session=s1");
    expect(openPageServerAddress(host, PAGE_SERVER, `${PAGE_SERVER.url}unknown?x=1`)).toBe(true);
    expect(opened).toEqual([]);
    expect(pageTabs.get(tabsOf(host, GENERIC_PAGE_KIND)[0]!.id)).toBe("/unknown?x=1");
    expect(openPageServerAddress(host, PAGE_SERVER, "https://example.com/path")).toBe(false);
});

test("@core typed page server addresses reuse a matching generic tab when both panes are full", () => {
    const opened: string[] = [];
    Object.assign(globalThis, { window: { veraDesktop: { openServedPage: (path: string) => void opened.push(path) } } });
    const host = harness();
    const path = `${PLAIN.path}?item=one`;
    const address = new URL(path, PAGE_SERVER.url).href;
    expect(openPageServerAddress(host, PAGE_SERVER, address)).toBe(true);
    const first = tabsOf(host, GENERIC_PAGE_KIND)[0]!;
    expect(pageTabs.get(first.id)).toBe(path);
    for (let index = 1; index < MAX_TABS; index++) host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    fillCenter(host);

    expect(openPageServerAddress(host, PAGE_SERVER, address)).toBe(true);
    expect(host.layout.locations.rightPane.activeTab?.id).toBe(first.id);
    expect(openPageServerAddress(host, PAGE_SERVER, new URL(`${PLAIN.path}?item=two`, PAGE_SERVER.url).href)).toBe(true);
    expect(currentToasts().at(-1)?.text).toBe(pageTabsFull(PLAIN.label));
    expect(tabsOf(host, GENERIC_PAGE_KIND)).toHaveLength(1);
    expect(pageTabs.get(first.id)).toBe(path);
    expect(opened).toEqual([]);
});

test("@core loopback addresses are blocked until retried after the page server origin is known", () => {
    const opened: string[] = [];
    Object.assign(globalThis, { window: { veraDesktop: { openServedPage: (path: string) => void opened.push(path) } } });
    const host = harness();
    for (const address of [
        "http://127.0.0.1:8372/usage",
        "localhost:8372/runs",
        "http://[::1]:8372/usage",
        "http://[::ffff:127.0.0.1]:8372/usage",
        "http://vera.localhost.:8372/usage",
        "http://127.1:8372/usage",
    ]) {
        expect(openPageServerAddress(host, undefined, address)).toBe(true);
    }
    expect(openPageServerAddress(host, undefined, "/usage")).toBe(true);
    expect(openPageServerAddress(host, undefined, "https://example.com/usage")).toBe(false);
    expect(openPageServerAddress(host, undefined, "https://localhost.example.com/usage")).toBe(false);
    expect(host.layout.locations.rightPane.tabs).toHaveLength(0);
    expect(opened).toEqual([]);

    expect(openPageServerAddress(host, PAGE_SERVER, "http://127.0.0.1:9999/usage")).toBe(false);
    expect(openPageServerAddress(host, PAGE_SERVER, "http://localhost:8372/usage")).toBe(true);
    expect(tabsOf(host, pageKindId(USAGE.path))).toHaveLength(1);
});

test("a page whose own kind is not registered opens in a generic tab", () => {
    const opened: string[] = [];
    Object.assign(globalThis, { window: { veraDesktop: { openServedPage: (path: string) => void opened.push(path) } } });
    const host = harness(pageKinds([]));
    openPageServerPath(host, NEST, NEST.path);
    expect(opened).toEqual([]);
    expect(pageTabs.get(tabsOf(host, GENERIC_PAGE_KIND)[0]!.id)).toBe(NEST.path);
});

test("a hidden or moved page kind opens in a generic tab", () => {
    const opened: string[] = [];
    Object.assign(globalThis, { window: { veraDesktop: { openServedPage: (path: string) => void opened.push(path) } } });
    const hidden = harness();
    hidden.dispatch({ type: "setContainerHidden", container: NEST_KIND, hidden: true });
    openPageServerPath(hidden, NEST, `${NEST.path}?id=1`);
    const moved = harness();
    moved.dispatch({ type: "moveContainer", container: NEST_KIND, location: "panel" });
    openPageServerPath(moved, NEST, `${NEST.path}?id=2`);
    expect(opened).toEqual([]);
    expect(pageTabs.get(tabsOf(hidden, GENERIC_PAGE_KIND)[0]!.id)).toBe(`${NEST.path}?id=1`);
    expect(pageTabs.get(tabsOf(moved, GENERIC_PAGE_KIND)[0]!.id)).toBe(`${NEST.path}?id=2`);
});

test("a link shows a notice when the generic page kind is unavailable", () => {
    const opened: string[] = [];
    Object.assign(globalThis, { window: { veraDesktop: { openServedPage: (path: string) => void opened.push(path) } } });
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    contributions.setUnavailable(new Set([CORE_CONTAINERS.browser]));
    const state = defaultLayout();
    const host: PageHost = { layout: resolveLayout(state, contributions.snapshot()), dispatch: () => undefined };
    openPageServerPath(host, PLAIN, `${PLAIN.path}?a=1`);
    expect(opened).toEqual([]);
    expect(currentToasts().at(-1)?.text).toBe(pageTabsFull(PLAIN.label));
});

test("a page that cannot open because both panes are full says so in a toast", () => {
    const host = harness();
    for (let index = 0; index < MAX_TABS; index++) host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    fillCenter(host);
    expect(host.layout.tabTotal).toBe(MAX_TABS);
    openPageServerPath(host, NEST, NEST.path);
    expect(currentToasts().at(-1)?.text).toBe(pageTabsFull("Nests"));
    expect(tabsOf(host, NEST_KIND)).toHaveLength(0);
});

test("@core only a full address on the host's page server is a page link", () => {
    expect(pageServerLink("http://127.0.0.1:8372/x/vera.nests/nests?id=1", PAGE_SERVER)).toEqual({ page: NEST, path: "/x/vera.nests/nests?id=1" });
    expect(pageServerLink("http://localhost:8372/usage", PAGE_SERVER)?.page).toEqual(USAGE);
    expect(pageServerLink("http://vera.localhost:8372/usage", PAGE_SERVER)?.page).toEqual(USAGE);
    expect(pageServerLink("http://127.0.0.1:9999/usage", PAGE_SERVER)).toBeUndefined();
    expect(pageServerLink("https://example.com/usage", PAGE_SERVER)).toBeUndefined();
    expect(pageServerLink("http://127.0.0.1:8372/x/vera.nests/missing?x=1", PAGE_SERVER)).toEqual({
        page: { label: "/x/vera.nests/missing?x=1", path: "/x/vera.nests/missing" },
        path: "/x/vera.nests/missing?x=1",
    });
    const unlisted = `/${"a".repeat(2_000)}`;
    expect(pageServerLink(`${PAGE_SERVER.url}${unlisted.slice(1)}`, PAGE_SERVER)).toEqual({ page: { label: unlisted, path: unlisted }, path: unlisted });
    for (const page of [NEST, PLAIN]) {
        const path = `${page.path}?item=${"a".repeat(2_000)}`;
        expect(pageServerLink(new URL(path, PAGE_SERVER.url).href, PAGE_SERVER)).toEqual({ page, path });
    }
    expect(pageServerLink("/usage", PAGE_SERVER)).toBeUndefined();
    expect(pageServerLink("Usage", PAGE_SERVER)).toBeUndefined();
    expect(pageServerLink("http://127.0.0.1:8372/usage", undefined)).toBeUndefined();
});

test("an address in running text ends before the punctuation that closes the sentence", () => {
    expect(splitAddresses("Page: http://127.0.0.1:8372/x/vera.nests/nests?id=1. Done")).toEqual([
        { kind: "text", text: "Page: " },
        { kind: "url", url: "http://127.0.0.1:8372/x/vera.nests/nests?id=1" },
        { kind: "text", text: ". Done" },
    ]);
    expect(splitAddresses("Open http://[::1]:8372/usage?days=7.")).toEqual([
        { kind: "text", text: "Open " },
        { kind: "url", url: "http://[::1]:8372/usage?days=7" },
        { kind: "text", text: "." },
    ]);
    expect(pageServerLink("http://[::1]:8372/usage?days=7", PAGE_SERVER)).toEqual({ page: USAGE, path: "/usage?days=7" });
    expect(splitAddresses("no address here")).toEqual([{ kind: "text", text: "no address here" }]);
});

const workbench: WorkbenchApi = {
    layout: resolveLayout(defaultLayout(), new ContributionRegistry().snapshot()),
    dispatch: () => undefined,
    run: () => undefined,
    hidden: new Set(),
    openMenu: () => undefined,
};

function withLinks(pageServer: ServedPagesAnswer | undefined, child: ReturnType<typeof createElement>, pageServerFailure?: string): string {
    return renderToStaticMarkup(
        createElement(RouterProvider, {
            commands: new CommandRegistry(),
            loaded: true,
            workbench: initialWorkbenchState(),
            restoredSessionId: undefined,
            dispatchWorkbench: () => {},
            getWorkbench: () => initialWorkbenchState(),
            proposeWorkbench: () => initialWorkbenchState(),
            children:
            createElement(WorkbenchContext.Provider, { value: workbench }, createElement(PageLinksProvider, { pageServer, pageServerFailure, children: child })),
        }),
    );
}

const noticeCall = (presentation: ToolCall["presentation"]): ToolCall => ({
    tool: "artifact_write",
    title: "artifact_write",
    args: {},
    state: "done",
    output: "ok",
    presentation,
});
const NEST_URL = `${PAGE_SERVER.url}x/vera.nests/nests?session=s1&artifact=raid`;
const LINKED = noticeCall({ kind: "tool_notice", text: `Artifact page: ${NEST_URL}`, link: LINK });

test("@core a notice with a link draws as a card under a collapsed run, titled by the link", () => {
    const html = withLinks(PAGE_SERVER, createElement(RunLine, { calls: [LINKED] }));
    expect(html).toContain("aria-expanded=\"false\"");
    expect(html).not.toContain("call-line");
    expect(html).toContain("class=\"page-card\"");
    expect(html).toContain(`data-page-card="${NOTICE_PATH.replace("&", "&amp;")}"`);
    expect(html).toContain("<span class=\"page-card-title\">Raid</span>");
    expect(html).not.toContain("Artifact page:");
});

test("a card cannot open until the page server is read, then an unlisted page can be opened", () => {
    const early = withLinks(undefined, createElement(RunLine, { calls: [LINKED] }));
    expect(early).toContain("class=\"page-card\"");
    expect(early).not.toContain("data-page-card");
    const unlisted = withLinks(PAGE_SERVER, createElement(RunLine, { calls: [noticeCall({ kind: "tool_notice", text: "Elsewhere", link: { title: "Gone", page: "/x/vera.gone/gone" } })] }));
    expect(unlisted).toContain('data-page-card="/x/vera.gone/gone"');
    expect(unlisted).toContain('class="page-card-title">Gone</span>');
});

test("@core a notice from before links, with a page address in its text, is a card titled by the artifact it names", () => {
    const old = noticeCall({ kind: "tool_notice", text: `Artifact page: ${NEST_URL}` });
    const html = withLinks(PAGE_SERVER, createElement(RunLine, { calls: [old] }));
    expect(html).toContain(`data-page-card="${NEST.path}?session=s1&amp;artifact=raid"`);
    expect(html).toContain("<span class=\"page-card-title\">raid</span>");
    const bare = withLinks(PAGE_SERVER, createElement(RunLine, { calls: [noticeCall({ kind: "tool_notice", text: `See ${PAGE_SERVER.url}x/vera.nests/nests` })] }));
    expect(bare).toContain("<span class=\"page-card-title\">Nests</span>");
    const unread = withLinks(undefined, createElement(RunLine, { calls: [old] }));
    expect(unread).not.toContain("page-card");
    expect(unread).toContain(`Artifact page: ${NEST_URL.replace("&", "&amp;")}`);
});

test("a notice with no address is its text, and the card opens the page on the link's query in its pane", () => {
    const plain = withLinks(PAGE_SERVER, createElement(RunLine, { calls: [noticeCall({ kind: "tool_notice", text: "The diff is too large to show." })] }));
    expect(plain).toContain("<p class=\"run-notice\">The diff is too large to show.</p>");

    const view = noticeView(LINKED.presentation as ToolNoticePresentation, PAGE_SERVER);
    expect(view).toMatchObject({ kind: "card", title: "Raid", open: { page: NEST, path: NOTICE_PATH } });
    const host = harness();
    if (view.kind === "card" && view.open !== undefined) openPageServerPath(host, view.open.page, view.open.path);
    const [tab] = tabsOf(host, NEST_KIND);
    expect(pageTabs.get(tab!.id)).toBe(NOTICE_PATH);
    expect(host.layout.locations.rightPane.activeTab?.id).toBe(tab!.id);
});

test("valid long notice queries still open listed pages", () => {
    const query = { one: "é".repeat(200), two: "é".repeat(200) };
    for (const page of [NEST, PLAIN]) {
        const path = `${page.path}?${new URLSearchParams(query)}`;
        expect(path.length).toBeGreaterThan(2_000);
        const notice: ToolNoticePresentation = { kind: "tool_notice", text: "Open page", link: { title: "Open", page: page.path, query } };
        expect(noticeView(notice, PAGE_SERVER)).toEqual({ kind: "card", title: "Open", open: { page, path } });
    }
});

test("a run with no notice draws none", () => {
    const call: ToolCall = { tool: "read", title: "read a", args: { path: "/w/a" }, state: "done", output: "" };
    expect(withLinks(PAGE_SERVER, createElement(RunLine, { calls: [call] }))).not.toContain("run-notice");
});

test("@core a page server address in a reply opens the page in the window and other links stay inert", () => {
    const text = "See [the nest](http://127.0.0.1:8372/x/vera.nests/nests?id=2), http://127.0.0.1:8372/usage. Also [site](https://example.com) and https://example.com/a.";
    const html = withLinks(PAGE_SERVER, createElement(Markdown, { text }));
    expect(html).toContain("data-page-link=\"/x/vera.nests/nests\">the nest</a>");
    expect(html).toContain("data-page-link=\"/usage\">http://127.0.0.1:8372/usage</a>");
    expect(html).toContain("<a href=\"https://example.com\" title=\"https://example.com\">site</a>");
    expect(html).not.toContain("data-page-link=\"https");
    expect(html).toContain("</a>. Also");
    const before = withLinks(undefined, createElement(Markdown, { text }));
    expect(before).not.toContain("data-page-link");
});

test("@core a notice link names an available app page and carries its query to the page's path", () => {
    expect(noticeTarget(LINK, PAGE_SERVER)).toEqual({ page: NEST, path: NOTICE_PATH });
    expect(noticeTarget({ title: "Nests", page: NEST.path }, PAGE_SERVER)?.path).toBe(NEST.path);
    expect(noticeTarget({ ...LINK, query: { q: "a b&c" } }, PAGE_SERVER)?.path).toBe(`${NEST.path}?q=a+b%26c`);
    expect(noticeTarget({ ...LINK, page: PLAIN.path }, PAGE_SERVER)).toBeUndefined();
    expect(noticeTarget({ ...LINK, page: USAGE.path }, PAGE_SERVER)).toEqual({ page: USAGE, path: NOTICE_PATH.replace(NEST.path, USAGE.path) });
    expect(noticeTarget({ ...LINK, page: "/x/vera.nests/missing" }, PAGE_SERVER)).toBeUndefined();
    expect(noticeTarget(LINK, undefined)).toBeUndefined();
    expect(noticeTarget({ ...LINK, page: USAGE.path }, undefined)).toBeUndefined();
});

test("@core a first link notice adds the page's tab behind the shown tab and marks it changed", () => {
    const host = harness();
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    const files = host.layout.locations.rightPane.activeTab!;
    noticePage(host, noticeTarget(LINK, PAGE_SERVER)!);

    const [added] = tabsOf(host, NEST_KIND);
    expect(added).toBeDefined();
    expect(pageTabs.get(added!.id)).toBe(NOTICE_PATH);
    expect(host.layout.locations.rightPane.activeTab?.id).toBe(files.id);
    expect(host.layout.locations.rightPane.visible).toBe(true);
    expect(tabDots.snapshot().has(NEST_KIND)).toBe(true);
});

test("@core a link notice never opens a hidden pane or switches tabs", () => {
    const host = harness();
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    host.dispatch({ type: "toggleLocation", location: "rightPane" });
    expect(host.layout.locations.rightPane.visible).toBe(false);
    noticePage(host, noticeTarget(LINK, PAGE_SERVER)!);
    expect(host.layout.locations.rightPane.visible).toBe(false);
    expect(tabsOf(host, NEST_KIND)).toHaveLength(1);
    expect(host.layout.locations.rightPane.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
    expect(tabDots.snapshot().has(NEST_KIND)).toBe(true);

    const empty = harness();
    expect(empty.layout.locations.rightPane.visible).toBe(false);
    tabDots.reset();
    noticePage(empty, noticeTarget(LINK, PAGE_SERVER)!);
    expect(empty.layout.locations.rightPane.visible).toBe(false);
    expect(tabsOf(empty, NEST_KIND)).toHaveLength(1);
    expect(tabDots.snapshot().has(NEST_KIND)).toBe(true);
});

test("@core an open pane that shows no tab shows the new page tab, with no change mark", () => {
    const host = harness();
    host.dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
    expect(host.layout.locations.rightPane.activeTab).toBeUndefined();
    noticePage(host, noticeTarget(LINK, PAGE_SERVER)!);
    const [added] = tabsOf(host, NEST_KIND);
    expect(host.layout.locations.rightPane.activeTab?.id).toBe(added!.id);
    expect(tabDots.snapshot().size).toBe(0);
});

test("@core a later link notice adds no second tab, keeps the tab's address and marks it only while it is not shown", () => {
    const host = harness();
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    noticePage(host, noticeTarget(LINK, PAGE_SERVER)!);
    const [tab] = tabsOf(host, NEST_KIND);
    tabDots.reset();

    noticePage(host, noticeTarget({ ...LINK, query: { session: "s1", artifact: "loot" } }, PAGE_SERVER)!);
    expect(tabsOf(host, NEST_KIND)).toHaveLength(1);
    expect(pageTabs.get(tab!.id)).toBe(NOTICE_PATH);
    expect(tabDots.snapshot().has(NEST_KIND)).toBe(true);

    tabDots.reset();
    host.dispatch({ type: "activateTab", tab: tab!.id });
    noticePage(host, noticeTarget(LINK, PAGE_SERVER)!);
    expect(tabDots.snapshot().size).toBe(0);
});

test("two notices before the layout updates ask for one tab", () => {
    const host = harness();
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    const stale: PageHost = { layout: host.layout, dispatch: host.dispatch };
    noticePage(stale, noticeTarget(LINK, PAGE_SERVER)!);
    noticePage(stale, noticeTarget({ ...LINK, query: { artifact: "loot" } }, PAGE_SERVER)!);
    expect(tabsOf(host, NEST_KIND)).toHaveLength(1);
    expect(pageTabs.get(tabsOf(host, NEST_KIND)[0]!.id)).toBe(NOTICE_PATH);
});

test("a link notice leaves a full pane as it is", () => {
    const host = harness();
    for (let index = 0; index < MAX_TABS; index++) host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    const toasts = currentToasts().length;
    noticePage(host, noticeTarget(LINK, PAGE_SERVER)!);
    expect(tabsOf(host, NEST_KIND)).toHaveLength(0);
    expect(tabDots.snapshot().size).toBe(0);
    expect(currentToasts()).toHaveLength(toasts);
});

test("@core a page tab is saved with the layout", () => {
    const host = harness();
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    noticePage(host, noticeTarget(LINK, PAGE_SERVER)!);
    const saved = forSave(host.state(), (container) => host.contributions.keepsTabsOut(container));
    expect(saved.panes.rightPane.tabs.map((tab) => tab.container)).toEqual([CORE_CONTAINERS.files, NEST_KIND]);

    const restored = parseLayout(JSON.parse(JSON.stringify(saved)))!;
    const withKind = new ContributionRegistry();
    registerCoreContributions(withKind);
    registerPaneKind(withKind, pageKinds(PAGE_SERVER.pages).find((kind) => kind.id === NEST_KIND)!);
    expect(resolveLayout(restored, withKind.snapshot()).locations.rightPane.tabs.map((tab) => tab.container.id)).toEqual([CORE_CONTAINERS.files, NEST_KIND]);

    // Until the host lists the page again its tab is out of sight, not lost.
    const without = new ContributionRegistry();
    registerCoreContributions(without);
    expect(resolveLayout(restored, without.snapshot()).locations.rightPane.tabs.map((tab) => tab.container.id)).toEqual([CORE_CONTAINERS.files]);
    expect(restored.panes.rightPane.tabs).toHaveLength(2);
});

test("a tab added in the background leaves the recent order and the active tab alone", () => {
    const host = harness();
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    const before = host.state();
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.plan, tab: "tab.back", background: true });
    const after = host.state();
    expect(after.panes.rightPane.tabs.map((tab) => tab.id)).toEqual([...before.panes.rightPane.tabs.map((tab) => tab.id), "tab.back"]);
    expect(after.recentTabs).toEqual(before.recentTabs);
    expect(after.panes.rightPane.active).toBe(before.panes.rightPane.active);
    host.dispatch({ type: "openTab", container: CORE_CONTAINERS.plan, tab: "tab.back", background: true });
    expect(host.state().panes.rightPane.tabs).toHaveLength(after.panes.rightPane.tabs.length);
});

test("the change marks are kept per window and clear by kind", () => {
    tabDots.mark(NEST_KIND);
    tabDots.mark("page:/x/vera.other/other");
    expect([...tabDots.snapshot()].sort()).toEqual([NEST_KIND, "page:/x/vera.other/other"]);
    tabDots.clear([NEST_KIND, "page:/x/vera.absent/absent"]);
    expect([...tabDots.snapshot()]).toEqual(["page:/x/vera.other/other"]);
    tabDots.clear([]);
    expect(tabDots.snapshot().size).toBe(1);
});

const NEST_ROUTE: ExtensionRoute = { kind: "extension", path: NEST.path, title: NEST.label };

test("@core the sidebar lists the pages that asked for a pane, and no others", () => {
    expect(extensionPages(PAGE_SERVER.pages)).toEqual([NEST]);
    expect(extensionPages([{ label: "Usage", path: "/usage", pane: true }])).toEqual([]);
    expect(extensionPages(Array.from({ length: PAGE_KIND_LIMIT + 4 }, (_, index): ServedPage => ({
        label: `Page ${index}`,
        path: `/x/vera.many/p${index}`,
        extensionId: "vera.many",
        pane: true,
    })))).toHaveLength(PAGE_KIND_LIMIT);
});

test("a page opened from the sidebar is one route per page, titled with the page's label", () => {
    expect(sameRoute(NEST_ROUTE, { ...NEST_ROUTE })).toBe(true);
    expect(sameRoute(NEST_ROUTE, { kind: "extension", path: "/x/vera.other/other", title: "Other" })).toBe(false);
    expect(sameRoute(NEST_ROUTE, { kind: "work" })).toBe(false);
    expect(routeTitle(NEST_ROUTE)).toBe("Nests");
});

test("@core a page opened from the sidebar draws its frame on the page without a query", () => {
    const html = withLinks(PAGE_SERVER, createElement(ExtensionPage, { route: NEST_ROUTE }));
    expect(html).toContain(`src="${PAGE_SERVER.url}x/vera.nests/nests"`);
    expect(html).toContain("title=\"Nests\"");
    expect(html).not.toContain("?");
    expect(withLinks(undefined, createElement(ExtensionPage, { route: NEST_ROUTE }))).toContain("Opening");
    expect(withLinks({ ...PAGE_SERVER, pages: [USAGE] }, createElement(ExtensionPage, { route: NEST_ROUTE }))).toContain("Not found");
});

test("@core generic tabs retain their individual paths and reuse only the same path", () => {
    const host = harness();
    openPageServerPath(host, PLAIN, `${PLAIN.path}?item=one`);
    const first = tabsOf(host, GENERIC_PAGE_KIND)[0]!;
    openPageServerPath(host, PLAIN, `${PLAIN.path}?item=two`);
    const second = tabsOf(host, GENERIC_PAGE_KIND)[1]!;
    expect(first.id).not.toBe(second.id);
    expect(pageTabs.get(first.id)).toBe(`${PLAIN.path}?item=one`);
    expect(pageTabs.get(second.id)).toBe(`${PLAIN.path}?item=two`);
    openPageServerPath(host, PLAIN, `${PLAIN.path}?item=one`);
    expect(tabsOf(host, GENERIC_PAGE_KIND)).toHaveLength(2);
    expect(host.layout.locations.rightPane.activeTab?.id).toBe(first.id);
    expect(tabsOf(host, CORE_CONTAINERS.browser)).toHaveLength(0);
});

test("@core full panes reuse an existing generic page but do not replace it for another path", () => {
    const host = harness();
    openPageServerPath(host, PLAIN, `${PLAIN.path}?item=one`);
    const first = tabsOf(host, GENERIC_PAGE_KIND)[0]!;
    for (let index = 1; index < MAX_TABS; index++) host.dispatch({ type: "openTab", container: CORE_CONTAINERS.files });
    fillCenter(host);
    openPageServerPath(host, PLAIN, `${PLAIN.path}?item=one`);
    expect(host.layout.locations.rightPane.activeTab?.id).toBe(first.id);
    openPageServerPath(host, PLAIN, `${PLAIN.path}?item=two`);
    expect(currentToasts().at(-1)?.text).toBe(pageTabsFull(PLAIN.label));
    expect(tabsOf(host, GENERIC_PAGE_KIND)).toHaveLength(1);
    expect(pageTabs.get(first.id)).toBe(`${PLAIN.path}?item=one`);
});

test("a generic frame loads an unlisted path and preserves its query and fragment", () => {
    const html = withLinks(PAGE_SERVER, createElement(PageFrame, { path: "/unknown", shown: "/unknown?x=1#part", allowUnlisted: true }));
    expect(html).toContain(`src="${PAGE_SERVER.url}unknown?x=1#part"`);
    expect(html).toContain('title="/unknown?x=1#part"');
    expect(html).toContain('aria-label="Open in your browser"');
    expect(withLinks(PAGE_SERVER, createElement(PageFrame, { path: "/unknown" }))).toContain("Not found");
});

test("a full page hides the frame's bar and keeps its Reload button for the command", () => {
    const framed = withLinks(PAGE_SERVER, createElement(PageFrame, { path: PLAIN.path }));
    expect(framed).toContain('<div class="browser-bar">');
    const full = withLinks(PAGE_SERVER, createElement(PageFrame, { path: PLAIN.path, fullPage: true }));
    expect(full).toContain('<div class="browser-bar" data-full-page="" aria-hidden="true">');
    expect(full).toContain("data-page-reload");
});

test("an unavailable page server shows its reason in the frame", () => {
    const html = withLinks(undefined, createElement(PageFrame, { path: "/usage" }), "the page server did not answer");
    expect(html).toContain("can&#x27;t open");
    expect(html).toContain("the page server did not answer");
});

test("generic page tabs move between content panes but not locations", () => {
    const host = harness();
    openPageServerPath(host, PLAIN, PLAIN.path);
    const tab = tabsOf(host, GENERIC_PAGE_KIND)[0]!;
    expect(switcherMenu(host.layout, "rightPane").some((entry) => entry.kind === "item" && entry.label === "Page")).toBe(false);
    expect(tabMenu(host.layout, tab.id, PLAIN.label, true)).toMatchObject([
        { kind: "item", label: "Move to center", disabled: false },
        { kind: "separator" },
        { kind: "item", label: "Close Plain" },
    ]);
    expect(viewMenu(host.layout, GENERIC_PAGE_KIND)).toEqual([]);
    expect(viewMenu(host.layout, CORE_CONTAINERS.files).some((entry) => entry.kind === "item" && entry.label === "Move to Page (Right Pane)")).toBe(false);
    expect(canDropInLocation({ kind: "item", type: "pane.tab", id: tab.id }, "sidebar")).toBe(false);
    expect(canDropInLocation({ kind: "item", type: "pane.tab", id: tab.id }, "panel")).toBe(false);
    expect(canDropInLocation({ kind: "item", type: "pane.tab", id: tab.id }, "rightPane")).toBe(false);
});

test("@core generic tabs are omitted from a real saved layout while dedicated tabs survive", () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-generic-layout-"));
    try {
        const host = harness();
        openPageServerPath(host, NEST, NEST.path);
        openPageServerPath(host, PLAIN, `${PLAIN.path}?item=one`);
        const saved = forSave(host.state(), (container) => host.contributions.keepsTabsOut(container));
        const store = new LayoutStore(join(directory, "layout.json"));
        expect(store.save(saved)).toBe(true);
        const loaded = store.load();
        expect(loaded).toEqual(saved);
        expect(loaded?.panes.rightPane.tabs.map((tab) => tab.container)).toEqual([NEST_KIND]);
        const restored = resolveLayout(loaded!, host.contributions.snapshot());
        expect(restored.locations.rightPane.activeTab?.container.id).toBe(NEST_KIND);
        expect(restored.locations.rightPane.tabs.some((tab) => tab.container.id === GENERIC_PAGE_KIND)).toBe(false);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
