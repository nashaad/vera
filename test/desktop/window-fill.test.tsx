import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { buildMenuTemplate } from "../../clients/desktop/src/app-menu.ts";
import { shortcutCommand } from "../../clients/desktop/src/shortcuts.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { LAYOUT_COMMANDS } from "../../clients/ui/src/commands/layout-commands.ts";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { activeSession, clearActiveSession, publishActiveSession, type ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import { OutputLog } from "../../clients/ui/src/state/outputLog.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { Workbench } from "../../clients/ui/src/workbench/Workbench.tsx";
import { WorkbenchProvider } from "../../clients/ui/src/workbench/WorkbenchProvider.tsx";
import { windowFillTarget } from "../../clients/ui/src/workbench/window-fill.ts";

import { restoreWindowFill, useWindowFillEscape, WindowFillButton } from "../../clients/ui/src/workbench/WindowFillButton.tsx";

interface FillFixture {
    readonly window: Window;
    readonly controller: () => LayoutController;
    readonly router: () => Router;
    readonly click: (selector: string) => Promise<void>;
    readonly publishSession: (agentId: string) => void;
    readonly nativeCommand: (command: string) => void;
}

async function withWorkbench(run: (fixture: FillFixture) => Promise<void>): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, HTMLTemplateElement: window.HTMLTemplateElement,
        HTMLStyleElement: window.HTMLStyleElement, HTMLDivElement: window.HTMLDivElement, SVGElement: window.SVGElement,
        ShadowRoot: window.ShadowRoot, customElements: window.customElements, Event: window.Event,
        MouseEvent: window.MouseEvent, KeyboardEvent: window.KeyboardEvent, ResizeObserver: window.ResizeObserver,
        MutationObserver: window.MutationObserver, getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const listeners = new Set<(event: DesktopEvent) => void>();
    const sidebarLoads: string[] = [];
    const bridge = {
        openExtensionCatalog: async () => ({ ok: true, available: false }),
        closeExtensionCatalog() {},
        loadLayout: async () => ({ ...defaultLayout(), hiddenViews: ["core.sessions"] }), saveLayout: async () => {},
        onEvent: (listener: (event: DesktopEvent) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        loadSidebarSettings: async () => { sidebarLoads.push("settings"); return undefined; },
        loadPins: async () => { sidebarLoads.push("pins"); return undefined; }, savePins: async () => {},
        loadSessionTags: async () => { sidebarLoads.push("tags"); return { sessions: {}, recent: [], order: [] }; },
        updateState: async () => undefined,
        reportComposerDraft: () => {},
        gitRead: async (request: { readonly kind: string }) => request.kind === "paths"
            ? { kind: "paths", ok: true, paths: [], truncated: false }
            : { kind: "state", ok: true, state: { repo: false } },
    };
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: bridge });
    const environment = { connection: { phase: "disconnected", sessionRows: [] }, log: new OutputLog(), refreshSessions: () => {} } as unknown as ViewEnvironment;
    const kinds = pageKinds([]);
    const hidden = new Set<string>();
    let controller!: LayoutController;
    let router!: Router;
    function Observe() { router = useRouter(); return null; }
    function Harness() {
        controller = useLayout(hidden, kinds);
        return <WorkbenchProvider layout={controller.layout} dispatch={controller.dispatch} run={controller.run} hidden={hidden}>
            <RouterProvider commands={controller.commands} loaded={controller.loaded}
                workbench={controller.workbench} restoredSessionId={controller.restoredSessionId}
                dispatchWorkbench={controller.dispatchWorkbench} getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
                <ViewEnvContext.Provider value={environment}><Observe />{controller.loaded ? <Workbench platform="darwin" /> : null}</ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchProvider>;
    }
    const publishSession = (agentId: string): void => publishActiveSession({
        bridge, agentId, contentId: "crow-fill", title: "Crow", folder: "/fixture",
        chat: false, watch: { status: "idle", history: [], live: [] }, send: () => {}, start: () => {},
    } as unknown as ActiveSession);
    const nativeCommand = (command: string): void => {
        for (const listener of listeners) listener({ type: "command", id: command });
    };
    const node = window.document.createElement("div");
    window.document.body.appendChild(node);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(node as unknown as HTMLElement);
    try {
        chatTabs.reset();
        await act(async () => { root.render(<Harness />); await Promise.resolve(); await Promise.resolve(); });
        expect(controller.loaded).toBe(true);
        await act(async () => {
            router.navigate({ kind: "session", agentId: "crow-fill", title: "Crow", chat: false });
            controller.dispatch({ type: "openTab", container: "core.files", tab: "files" });
        });
        await act(async () => publishSession("crow-fill"));
        const click = async (selector: string) => {
            const button = window.document.querySelector(selector) as HTMLButtonElement | null;
            expect(button).not.toBeNull();
            await act(async () => { button!.click(); });
        };
        await run({ window, controller: () => controller, router: () => router, click, publishSession, nativeCommand });
        expect(sidebarLoads).toEqual([]);
    } finally {
        await act(async () => { restoreWindowFill(); root.unmount(); });
        clearActiveSession("crow-fill");
        chatTabs.reset();
        pageTabs.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

function visibleButton(window: Window, label: string): Element | null {
    return Array.from(window.document.querySelectorAll(`[aria-label="${label}"]`))
        .find((button) => button.closest("[hidden]") === null) ?? null;
}

test("@core the fill workbench releases its session, tabs and fill", async () => {
    await withWorkbench(async ({ click }) => {
        await act(async () => {
            chatTabs.add("fixture-chat", { kind: "session", agentId: "crow-chat", title: "Crow", folder: undefined, chat: true });
            pageTabs.show("fixture-page", "/fixture");
        });
        await click('[data-tab-body="files"] [aria-label="Fill window"]');
        expect(activeSession()?.contentId).toBe("crow-fill");
        expect(chatTabs.get("fixture-chat")).toBeDefined();
        expect(pageTabs.get("fixture-page")).toBe("/fixture");
        expect(windowFillTarget()).toEqual({ tab: "files", view: "core.files" });
    });
    expect(activeSession()).toBeUndefined();
    expect(chatTabs.snapshot().size).toBe(0);
    expect(pageTabs.snapshot().size).toBe(0);
    expect(windowFillTarget()).toBeUndefined();
});

test("@core Escape restores fill only from the right pane", async () => {
    await withWorkbench(async ({ window, click }) => {
        await click('[data-tab-body="files"] [aria-label="Fill window"]');
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(true);
        const center = window.document.createElement("button");
        window.document.body.appendChild(center);
        const pane = window.document.querySelector<HTMLElement>('[data-tab="files"]')!;
        const escape = () => window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await act(async () => { center.focus(); escape(); });
        expect(visibleButton(window, "Restore window")).not.toBeNull();
        await act(async () => { pane.focus(); escape(); });
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        expect(visibleButton(window, "Fill window")).not.toBeNull();
    });
});

test("@core selecting Changes or a second Files tab restores the window", async () => {
    await withWorkbench(async ({ window, controller, click }) => {
        await act(async () => controller().dispatch({ type: "openTab", container: "core.changes", tab: "changes", background: true }));
        await click('[data-tab-body="files"] [aria-label="Fill window"]');
        expect(visibleButton(window, "Restore window")).not.toBeNull();
        expect(window.document.querySelector('[data-location="rightPane"] .pane-top [aria-label="Toggle Right Pane"]')).toBeNull();
        await click('[data-tab="changes"]');
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        expect(visibleButton(window, "Fill window")).not.toBeNull();
        expect(visibleButton(window, "Restore window")).toBeNull();
        expect(window.document.querySelector('[data-location="rightPane"] .pane-top [aria-label="Toggle Right Pane"]')).not.toBeNull();
        await click('[data-tab="files"]');
        await act(async () => controller().dispatch({ type: "openTab", container: "core.files", tab: "files-two", background: true }));
        await click('[data-tab-body="files"] [aria-label="Fill window"]');
        await click('[data-tab="files-two"]');
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        expect(visibleButton(window, "Restore window")).toBeNull();
        expect(visibleButton(window, "Fill window")).not.toBeNull();
    });
});

test("@core a batched tab change and return still restores the window", async () => {
    await withWorkbench(async ({ window, controller, click }) => {
        await act(async () => controller().dispatch({ type: "openTab", container: "core.changes", tab: "changes", background: true }));
        await click('[data-tab-body="files"] [aria-label="Fill window"]');
        await act(async () => {
            controller().dispatch({ type: "activateTab", location: "rightPane", tab: "changes" });
            controller().dispatch({ type: "activateTab", location: "rightPane", tab: "files" });
        });
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        expect(visibleButton(window, "Fill window")).not.toBeNull();
    });
});

test("@core moving the filled view or its container out of the right pane restores the window", async () => {
    for (const move of ["view", "container"] as const) {
        await withWorkbench(async ({ window, controller, click }) => {
            await click('[data-tab-body="files"] [aria-label="Fill window"]');
            await act(async () => {
                if (move === "view") controller().dispatch({ type: "moveView", view: "core.files", to: { location: "sidebar" } });
                else controller().dispatch({ type: "moveContainer", container: "core.files", location: "panel" });
            });
            expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
            expect(visibleButton(window, "Restore window")).toBeNull();
            expect(visibleButton(window, "Fill window")).toBeNull();
            await act(async () => controller().run(move === "view" ? LAYOUT_COMMANDS.viewReset : LAYOUT_COMMANDS.containerReset,
                move === "view" ? { view: "core.files" } : { container: "core.files" }));
            await act(async () => controller().dispatch({ type: "activateContainer", container: "core.files" }));
            expect(visibleButton(window, "Fill window")).not.toBeNull();
        });
    }
});

test("@core Settings and a session switch keep fill, while another page restores it", async () => {
    await withWorkbench(async ({ window, router, click, publishSession }) => {
        await click('[data-tab-body="files"] [aria-label="Fill window"]');
        await act(async () => router().navigate({ kind: "settings" }));
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(true);
        await act(async () => router().navigate({ kind: "session", agentId: "crow-fill", title: "Crow", chat: false }));
        await act(async () => publishSession("crow-fill"));
        expect(visibleButton(window, "Restore window")).not.toBeNull();
        await act(async () => router().navigate({ kind: "session", agentId: "crow-other", title: "Other crow", chat: false }));
        await act(async () => publishSession("crow-other"));
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(true);
        expect(visibleButton(window, "Restore window")).not.toBeNull();
        await act(async () => router().navigate({ kind: "devices" }));
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        await act(async () => router().navigate({ kind: "session", agentId: "crow-other", title: "Other crow", chat: false }));
        await act(async () => publishSession("crow-other"));
        expect(visibleButton(window, "Fill window")).not.toBeNull();
        expect(visibleButton(window, "Restore window")).toBeNull();
    });
});

test("@core closing a filled tab or hiding the pane restores the window", async () => {
    await withWorkbench(async ({ window, controller, click }) => {
        await click('[data-tab-body="files"] [aria-label="Fill window"]');
        await click('[data-close="files"]');
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        await act(async () => controller().dispatch({ type: "openTab", container: "core.files", tab: "files-again" }));
        expect(visibleButton(window, "Fill window")).not.toBeNull();
        await click('[data-tab-body="files-again"] [aria-label="Fill window"]');
        await act(async () => controller().run(LAYOUT_COMMANDS.toggleRightPane));
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        await act(async () => controller().run(LAYOUT_COMMANDS.toggleRightPane));
        expect(visibleButton(window, "Fill window")).not.toBeNull();
        expect(visibleButton(window, "Restore window")).toBeNull();
    });
});

test("@core Files and Changes offer fill only in their own active right-pane tabs", async () => {
    await withWorkbench(async ({ window, controller, click }) => {
        expect(visibleButton(window, "Fill window")).not.toBeNull();
        await act(async () => controller().dispatch({ type: "openTab", container: "core.changes", tab: "changes" }));
        expect(window.document.querySelector('[data-tab-body="changes"] [aria-label="Fill window"]')).not.toBeNull();
        await click('[data-tab-body="changes"] [aria-label="Fill window"]');
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(true);
        await click('[data-tab-body="changes"] [aria-label="Restore window"]');
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
    });

    for (const kind of ["files", "changes"] as const) {
        for (const location of ["sidebar", "panel"] as const) {
            await withWorkbench(async ({ window, controller }) => {
                await act(async () => controller().dispatch({ type: "moveContainer", container: `core.${kind}`, location }));
                const view = window.document.querySelector(`[data-location="${location}"] [data-view="core.${kind}"]`);
                expect(view?.querySelector(`.${kind}-view`)).not.toBeNull();
                expect(view?.querySelector('[aria-label="Fill window"]')).toBeNull();
            });
        }

        await withWorkbench(async ({ window, controller }) => {
            await act(async () => controller().dispatch({ type: "moveView", view: `core.${kind}`, to: { location: "rightPane" } }));
            const view = window.document.querySelector(`[data-placement="rightPane"] [data-view="core.${kind}"]`);
            expect(view?.querySelector(`.${kind}-view`)).not.toBeNull();
            expect(view?.querySelector('[aria-label="Fill window"]')).toBeNull();
            expect(controller().layout.locations.rightPane.activeTab?.container.generated).toBe(true);
        });
    }

    await withWorkbench(async ({ window, controller }) => {
        await act(async () => controller().dispatch({ type: "moveView", view: "core.files", to: { container: "core.changes" } }));
        const files = window.document.querySelector('[data-placement="rightPane"] [data-view="core.files"]');
        const changes = window.document.querySelector('[data-placement="rightPane"] [data-view="core.changes"]');
        expect(files?.querySelector(".files-view")).not.toBeNull();
        expect(files?.querySelector('[aria-label="Fill window"]')).toBeNull();
        expect(changes?.querySelector('[aria-label="Fill window"]')).not.toBeNull();
    });
});

test("@core Changes body keeps its flex layout in every placement", async () => {
    const viewsCss = await Bun.file(new URL("../../clients/ui/src/styles/views.css", import.meta.url)).text();
    const changesCss = await Bun.file(new URL("../../clients/ui/src/styles/changes.css", import.meta.url)).text();
    const installStyles = (window: Window) => {
        const style = window.document.createElement("style");
        style.textContent = `:root { --vera-space: 4px; }\n${viewsCss}\n${changesCss}`;
        window.document.head.appendChild(style);
    };
    const checkBody = (window: Window, placement: string) => {
        const body = window.document.querySelector(`${placement} [data-view="core.changes"] > .view-body`);
        if (body === null) throw new Error(`Missing Changes body in ${placement}`);
        expect(body.querySelector(":scope > .changes-view")).not.toBeNull();
        const style = window.getComputedStyle(body);
        expect([style.display, style.flexDirection, style.overflow, style.paddingTop, style.paddingBottom])
            .toEqual(["flex", "column", "hidden", "0px", "0px"]);
    };

    await withWorkbench(async ({ window, controller, router, click }) => {
        installStyles(window);
        await act(async () => controller().dispatch({ type: "openTab", container: "core.changes", tab: "changes" }));
        checkBody(window, '[data-placement="rightPane"]');
        await click('[data-tab-body="changes"] [aria-label="Fill window"]');
        checkBody(window, '[data-placement="rightPane"]');
        await click('[data-tab-body="changes"] [aria-label="Restore window"]');
        checkBody(window, '[data-placement="rightPane"]');
        await act(async () => controller().dispatch({ type: "moveView", view: "core.plan", to: { container: "core.changes" } }));
        await act(async () => controller().dispatch({ type: "setViewCollapsed", view: "core.changes", collapsed: true }));
        const collapsed = window.document.querySelector('[data-placement="rightPane"] [data-view="core.changes"] > .view-body');
        if (collapsed === null) throw new Error("Missing collapsed Changes body");
        expect(collapsed.hasAttribute("hidden")).toBe(true);
        expect(window.getComputedStyle(collapsed).display).toBe("none");
        await act(async () => controller().dispatch({ type: "setViewCollapsed", view: "core.changes", collapsed: false }));
        checkBody(window, '[data-placement="rightPane"]');
        await act(async () => router().moveContent({
            type: "moveContent", from: "rightPane", tab: "changes",
            expectedCenter: controller().workbench.layout.panes.center.active, expectedRoute: router().route,
        }));
        checkBody(window, '[data-placement="center"]');
        await act(async () => clearActiveSession("crow-fill"));
        const empty = window.document.querySelector('[data-placement="center"] [data-view="core.changes"] > .view-body');
        if (empty === null) throw new Error("Missing empty Changes body");
        expect(empty.querySelector(":scope > .view-empty")).not.toBeNull();
        expect(window.getComputedStyle(empty).overflow).toBe("auto");
    });

    for (const location of ["sidebar", "panel"] as const) {
        await withWorkbench(async ({ window, controller }) => {
            installStyles(window);
            await act(async () => controller().dispatch({ type: "moveContainer", container: "core.changes", location }));
            checkBody(window, `[data-location="${location}"]`);
        });
    }
});

test("@core Review body keeps its flex layout in every placement", async () => {
    const viewsCss = await Bun.file(new URL("../../clients/ui/src/styles/views.css", import.meta.url)).text();
    const rightViewsCss = await Bun.file(new URL("../../clients/ui/src/styles/right-views.css", import.meta.url)).text();
    const installStyles = (window: Window) => {
        const style = window.document.createElement("style");
        style.textContent = `:root { --vera-space: 4px; }\n${viewsCss}\n${rightViewsCss}`;
        window.document.head.appendChild(style);
    };
    const checkBody = (window: Window, placement: string) => {
        const body = window.document.querySelector(`${placement} [data-view="core.review"] > .view-body`);
        if (body === null) throw new Error(`Missing Review body in ${placement}`);
        expect(body.querySelector(":scope > .review")).not.toBeNull();
        const style = window.getComputedStyle(body);
        expect([style.display, style.flexDirection, style.overflow, style.paddingTop, style.paddingBottom])
            .toEqual(["flex", "column", "hidden", "0px", "0px"]);
    };

    await withWorkbench(async ({ window, controller, router }) => {
        installStyles(window);
        await act(async () => controller().dispatch({ type: "openTab", container: "core.review", tab: "review" }));
        checkBody(window, '[data-placement="rightPane"]');
        await act(async () => controller().dispatch({ type: "moveView", view: "core.plan", to: { container: "core.review" } }));
        await act(async () => controller().dispatch({ type: "setViewCollapsed", view: "core.review", collapsed: true }));
        const collapsed = window.document.querySelector('[data-placement="rightPane"] [data-view="core.review"] > .view-body');
        if (collapsed === null) throw new Error("Missing collapsed Review body");
        expect(collapsed.hasAttribute("hidden")).toBe(true);
        expect(window.getComputedStyle(collapsed).display).toBe("none");
        await act(async () => controller().dispatch({ type: "setViewCollapsed", view: "core.review", collapsed: false }));
        checkBody(window, '[data-placement="rightPane"]');
        await act(async () => router().moveContent({
            type: "moveContent", from: "rightPane", tab: "review",
            expectedCenter: controller().workbench.layout.panes.center.active, expectedRoute: router().route,
        }));
        checkBody(window, '[data-placement="center"]');
        await act(async () => clearActiveSession("crow-fill"));
        const empty = window.document.querySelector('[data-placement="center"] [data-view="core.review"] > .view-body');
        if (empty === null) throw new Error("Missing empty Review body");
        expect(empty.querySelector(":scope > .view-empty")).not.toBeNull();
        expect(window.getComputedStyle(empty).overflow).toBe("auto");
    });

    for (const location of ["sidebar", "panel"] as const) {
        await withWorkbench(async ({ window, controller }) => {
            installStyles(window);
            await act(async () => controller().dispatch({ type: "moveContainer", container: "core.review", location }));
            checkBody(window, `[data-location="${location}"]`);
            const review = window.document.querySelector(`[data-location="${location}"] [data-view="core.review"] > .view-body > .review`);
            if (review === null) throw new Error(`Missing ${location} Review`);
            expect(window.getComputedStyle(review).paddingTop).toBe(location === "sidebar" ? "calc(4px * 2.5)" : "4px");
        });
    }
});

test("@core resetting or moving a filled Changes view restores the window", async () => {
    await withWorkbench(async ({ window, controller, click }) => {
        await act(async () => controller().dispatch({ type: "openTab", container: "core.changes", tab: "changes" }));
        await click('[data-tab-body="changes"] [aria-label="Fill window"]');
        await act(async () => controller().run(LAYOUT_COMMANDS.viewReset, { view: "core.changes" }));
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        await click('[data-tab-body="changes"] [aria-label="Fill window"]');
        await act(async () => controller().dispatch({ type: "moveContainer", container: "core.changes", location: "panel" }));
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        expect(window.document.querySelector('[data-location="panel"] [data-view="core.changes"] [aria-label="Fill window"]')).toBeNull();
    });
});

test("@core closing a background tab leaves the active tab filled", async () => {
    await withWorkbench(async ({ window, controller, click }) => {
        await act(async () => controller().dispatch({ type: "openTab", container: "core.changes", tab: "changes" }));
        await click('[data-tab="files"]');
        await click('[data-tab-body="files"] [aria-label="Fill window"]');
        await click('[data-close="changes"]');
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(true);
        expect(visibleButton(window, "Restore window")).not.toBeNull();
    });
});

test("@core Reset Location restores fill even when the active tab stays in place", async () => {
    for (const reset of ["view", "container"] as const) {
        await withWorkbench(async ({ window, click }) => {
            await click('[data-tab-body="files"] [aria-label="Fill window"]');
            if (reset === "view") {
                await click('[data-tab-body="files"] [aria-label="Files options"]');
            } else {
                const tab = window.document.querySelector('[data-tab="files"]')!;
                await act(async () => tab.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
            }
            const entry = Array.from(window.document.querySelectorAll('[role="menuitem"]'))
                .find((item) => item.textContent === "Reset Location") as HTMLButtonElement | undefined;
            expect(entry).toBeDefined();
            await act(async () => entry!.click());
            expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
            expect(visibleButton(window, "Fill window")).not.toBeNull();
        });
    }
});

test("@core the View menu and native shortcut restore fill when hiding the pane", async () => {
    await withWorkbench(async ({ window, click, nativeCommand }) => {
        const menu = buildMenuTemplate("darwin", nativeCommand).find((item) => item.label === "View");
        expect(Array.isArray(menu?.submenu)).toBe(true);
        const item = Array.isArray(menu?.submenu)
            ? menu.submenu.find((entry) => entry.id === LAYOUT_COMMANDS.toggleRightPane)
            : undefined;
        expect(item?.click).toBeDefined();
        const shortcut = shortcutCommand({
            type: "keyDown", code: "KeyB", alt: true, shift: false, control: false, meta: true, isAutoRepeat: false,
        }, "darwin");
        expect(shortcut).toBe(LAYOUT_COMMANDS.toggleRightPane);
        for (const hide of [() => item!.click!({} as never, {} as never, {} as never), () => nativeCommand(shortcut!)]) {
            await click('[data-tab-body="files"] [aria-label="Fill window"]');
            expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(true);
            await act(async () => hide());
            expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
            expect(window.document.querySelector('[data-location="rightPane"]')).toBeNull();
            await act(async () => nativeCommand(LAYOUT_COMMANDS.toggleRightPane));
            expect(visibleButton(window, "Fill window")).not.toBeNull();
        }
    });
});

test("@core removing or hiding the filled view or container restores the window", async () => {
    for (const action of ["move", "hide", "collapse", "hide-container"] as const) {
        await withWorkbench(async ({ window, controller, click }) => {
            await act(async () => controller().dispatch({ type: "moveView", view: "core.plan", to: { container: "core.files" } }));
            await click('[data-tab-body="files"] [aria-label="Fill window"]');
            await act(async () => {
                if (action === "move") controller().dispatch({ type: "moveView", view: "core.files", to: { container: "core.sessions" } });
                else if (action === "hide") controller().dispatch({ type: "setViewHidden", view: "core.files", hidden: true });
                else if (action === "collapse") controller().dispatch({ type: "setViewCollapsed", view: "core.files", collapsed: true });
                else controller().dispatch({ type: "setContainerHidden", container: "core.files", hidden: true });
            });
            expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
            expect(visibleButton(window, "Restore window")).toBeNull();
        });
    }
});

function EscapeHandler() {
    useWindowFillEscape();
    return null;
}

test("@core Escape restores a filled pane when its live content has focus", async () => {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, Event: window.Event, KeyboardEvent: window.KeyboardEvent,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => root.render(<>
            <EscapeHandler />
            <div data-location="rightPane"><WindowFillButton target={{ tab: "files", view: "core.files" }} /><button>Pane</button></div>
            <div data-placement="rightPane"><button>Live content</button></div>
            <div data-placement="center"><button>Center content</button></div>
        </>));
        const fill = window.document.querySelector('[aria-label="Fill window"]') as HTMLButtonElement;
        const [pane, live, center] = Array.from(window.document.querySelectorAll("button")).slice(1);
        const escape = () => window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await act(async () => { fill.click(); });
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(true);
        await act(async () => { center?.focus(); escape(); });
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(true);
        await act(async () => { live?.focus(); escape(); });
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        await act(async () => { fill.click(); pane?.focus(); escape(); });
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
    } finally {
        await act(async () => { restoreWindowFill(); root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
