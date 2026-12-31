import { expect, test } from "bun:test";
import { Window } from "happy-dom";

import { LAYOUT_COMMANDS, registerLayoutCommands } from "../../clients/ui/src/commands/layout-commands.ts";
import { containerMenu, MOVE_TAB_TO_CENTER, switcherMenu, tabMenu, viewMenu, type MenuEntry } from "../../clients/ui/src/commands/menus.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { focusedTabClose, registerFocusedTabClose } from "../../clients/ui/src/commands/focused-tab-close.ts";
import { registerThemeCommands, THEME_COMMANDS } from "../../clients/ui/src/commands/theme-commands.ts";
import { defaultLayout, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import type { LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { reduceLayout } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { THEME_NAMES, type ThemeChoice } from "../../clients/ui/src/theme/tokens.ts";

const REGISTRY: RegistrySnapshot = {
    containers: [
        { id: "c.sessions", title: "Sessions", icon: "sessions", location: "sidebar" },
        { id: "c.vera", title: "Vera", icon: "vera", location: "rightPane" },
        { id: "c.output", title: "Output", icon: "output", location: "panel" },
    ],
    views: [
        { id: "v.sessions", title: "Sessions", container: "c.sessions" },
        { id: "v.host", title: "Host", container: "c.vera" },
        { id: "v.notes", title: "Notes", container: "c.vera" },
        { id: "v.output", title: "Output", container: "c.output" },
    ],
};

function wired(): { registry: CommandRegistry; actions: LayoutAction[] } {
    const registry = new CommandRegistry();
    const actions: LayoutAction[] = [];
    registerLayoutCommands(registry, (action) => actions.push(action));
    return { registry, actions };
}

function labels(entries: readonly MenuEntry[]): string[] {
    return entries.flatMap((entry) => (entry.kind === "item" ? [entry.label] : []));
}

test("@core the command registry runs a command and says when none exists", () => {
    const registry = new CommandRegistry();
    const ran: unknown[] = [];
    const dispose = registry.register({ id: "a.b", title: "A", run: (args) => ran.push(args) });
    expect(registry.execute("a.b", { x: 1 })).toBe(true);
    expect(ran).toEqual([{ x: 1 }]);
    expect(registry.execute("missing")).toBe(false);
    expect(() => registry.register({ id: "a.b", title: "Again", run: () => {} })).toThrow("already registered");
    dispose();
    expect(registry.has("a.b")).toBe(false);
});

test("@core every layout action has a command that dispatches the matching action", () => {
    const { registry, actions } = wired();
    registry.execute(LAYOUT_COMMANDS.toggleSidebar);
    registry.execute(LAYOUT_COMMANDS.togglePanel);
    registry.execute(LAYOUT_COMMANDS.toggleRightPane);
    registry.execute(LAYOUT_COMMANDS.closeTab);
    registry.execute(LAYOUT_COMMANDS.reset);
    registry.execute(LAYOUT_COMMANDS.viewMoveTo, { view: "v.host", location: "panel" });
    registry.execute(LAYOUT_COMMANDS.viewMoveTo, { view: "v.host", container: "c.output", index: 1 });
    registry.execute(LAYOUT_COMMANDS.viewHide, { view: "v.host" });
    registry.execute(LAYOUT_COMMANDS.viewShow, { view: "v.host" });
    registry.execute(LAYOUT_COMMANDS.viewCollapse, { view: "v.host" });
    registry.execute(LAYOUT_COMMANDS.viewExpand, { view: "v.host" });
    registry.execute(LAYOUT_COMMANDS.viewReset, { view: "v.host" });
    registry.execute(LAYOUT_COMMANDS.containerMoveTo, { container: "c.vera", location: "sidebar", index: 0 });
    registry.execute(LAYOUT_COMMANDS.containerHide, { container: "c.vera" });
    registry.execute(LAYOUT_COMMANDS.containerShow, { container: "c.vera" });
    registry.execute(LAYOUT_COMMANDS.containerActivate, { container: "c.vera" });
    registry.execute(LAYOUT_COMMANDS.tabOpen, { container: "c.vera" });
    registry.execute(LAYOUT_COMMANDS.tabActivate, { tab: "tab.1" });
    registry.execute(LAYOUT_COMMANDS.tabClose, { tab: "tab.1" });
    registry.execute(LAYOUT_COMMANDS.containerReset, { container: "c.vera" });
    expect(actions).toEqual([
        { type: "toggleLocation", location: "sidebar" },
        { type: "toggleLocation", location: "panel" },
        { type: "toggleLocation", location: "rightPane" },
        { type: "closeActiveTab" },
        { type: "resetLayout" },
        { type: "moveView", view: "v.host", to: { location: "panel" } },
        { type: "moveView", view: "v.host", to: { container: "c.output", index: 1 } },
        { type: "setViewHidden", view: "v.host", hidden: true },
        { type: "setViewHidden", view: "v.host", hidden: false },
        { type: "setViewCollapsed", view: "v.host", collapsed: true },
        { type: "setViewCollapsed", view: "v.host", collapsed: false },
        { type: "resetView", view: "v.host" },
        { type: "moveContainer", container: "c.vera", location: "sidebar", index: 0 },
        { type: "setContainerHidden", container: "c.vera", hidden: true },
        { type: "setContainerHidden", container: "c.vera", hidden: false },
        { type: "activateContainer", container: "c.vera" },
        { type: "openTab", container: "c.vera" },
        { type: "activateTab", tab: "tab.1" },
        { type: "closeTab", tab: "tab.1" },
        { type: "resetContainer", container: "c.vera" },
    ]);
});

test("layout commands reject missing or malformed arguments without dispatching", () => {
    const { registry, actions } = wired();
    expect(() => registry.execute(LAYOUT_COMMANDS.viewHide)).toThrow("Missing argument view");
    expect(() => registry.execute(LAYOUT_COMMANDS.viewMoveTo, { view: "v.host" })).toThrow("Missing argument location");
    expect(() => registry.execute(LAYOUT_COMMANDS.containerMoveTo, { container: "c.vera", location: "nowhere" }))
        .toThrow("Missing argument location");
    expect(() => registry.execute(LAYOUT_COMMANDS.containerHide, { container: 4 })).toThrow("Missing argument container");
    expect(actions).toEqual([]);
});

test("a bad index is dropped rather than passed on", () => {
    const { registry, actions } = wired();
    registry.execute(LAYOUT_COMMANDS.viewMoveTo, { view: "v.host", location: "panel", index: -1 });
    registry.execute(LAYOUT_COMMANDS.viewMoveTo, { view: "v.host", location: "panel", index: 1.5 });
    expect(actions).toEqual([
        { type: "moveView", view: "v.host", to: { location: "panel" } },
        { type: "moveView", view: "v.host", to: { location: "panel" } },
    ]);
});

test("disposing the layout commands removes them all", () => {
    const registry = new CommandRegistry();
    const dispose = registerLayoutCommands(registry, () => {});
    expect(registry.list().length).toBe(Object.keys(LAYOUT_COMMANDS).length);
    dispose();
    expect(registry.list()).toEqual([]);
});

test("the view menu offers every location, hide and reset, and runs real commands", () => {
    const layout = resolveLayout(defaultLayout(), REGISTRY);
    const entries = viewMenu(layout, "v.sessions");
    expect(labels(entries)).toEqual([
        "Hide Sessions",
        "Move to Sidebar",
        "Move to Right Pane",
        "Move to Panel",
        "Move to Vera (Right Pane)",
        "Move to Output (Panel)",
        "Reset Location",
    ]);
    const registry = new CommandRegistry();
    registerLayoutCommands(registry, () => {});
    for (const entry of entries) {
        if (entry.kind === "item") expect(registry.has(entry.command)).toBe(true);
    }
});

test("a view that is alone in its own generated container cannot be moved to where it already is", () => {
    const moved = reduceLayout(defaultLayout(), { type: "moveView", view: "v.sessions", to: { location: "panel" } }, REGISTRY);
    const entries = viewMenu(resolveLayout(moved, REGISTRY), "v.sessions");
    const toPanel = entries.find((entry) => entry.kind === "item" && entry.label === "Move to Panel");
    expect(toPanel).toMatchObject({ disabled: true });
    expect(labels(entries)).not.toContain("Move to New Container");
});

test("a view in a shared container lists its siblings with their visibility and can leave as a new container", () => {
    const hidden = reduceLayout(defaultLayout(), { type: "setViewHidden", view: "v.notes", hidden: true }, REGISTRY);
    const entries = viewMenu(resolveLayout(hidden, REGISTRY), "v.host");
    const sibling = entries.find((entry) => entry.kind === "item" && entry.label === "Notes");
    expect(sibling).toMatchObject({ command: LAYOUT_COMMANDS.viewShow, checked: false });
    expect(labels(entries)).toContain("Move to New Container");
});

test("the container menu disables the current location and the switcher menu lists every container there", () => {
    const layout = resolveLayout(defaultLayout(), REGISTRY);
    const entries = containerMenu(layout, "c.vera");
    expect(entries.find((entry) => entry.kind === "item" && entry.label === "Move to Right Pane")).toMatchObject({ disabled: true });
    expect(labels(entries)).toContain("Reset Location");
    const hidden = reduceLayout(defaultLayout(), { type: "setContainerHidden", container: "c.output", hidden: true }, REGISTRY);
    expect(switcherMenu(resolveLayout(hidden, REGISTRY), "panel")).toEqual([
        { kind: "item", label: "Output", command: LAYOUT_COMMANDS.containerShow, args: { container: "c.output" }, checked: false },
    ]);
});

test("@core Chat menus keep Close Chat and move without Hide Chat or location moves", () => {
    const registry: RegistrySnapshot = {
        containers: [
            { id: "core.chat", title: "Chat", icon: "chat", location: "rightPane" },
            { id: "page:/usage", title: "Usage", icon: "page", location: "rightPane" },
        ],
        views: [
            { id: "core.chat", title: "Chat", container: "core.chat" },
            { id: "page:/usage", title: "Usage", container: "page:/usage" },
        ],
    };
    let state = reduceLayout(defaultLayout(), { type: "openTab", container: "core.chat" }, registry);
    state = reduceLayout(state, { type: "openTab", container: "page:/usage" }, registry);
    state = reduceLayout(state, { type: "openTab", container: "core.chat", tab: "center-chat", area: "center" }, registry);
    const layout = resolveLayout(state, registry);
    expect(containerMenu(layout, "core.chat")).toEqual([]);
    const rightChat = tabMenu(layout, "tab.1", "Chat", true);
    expect(labels(rightChat)).toEqual(["Move to center", "Close Chat"]);
    expect(rightChat.at(-1)).toEqual({ kind: "item", label: "Close Chat", command: LAYOUT_COMMANDS.tabClose, args: { tab: "tab.1" } });
    const centerChat = tabMenu(layout, "center-chat", "Chat", undefined, "center");
    expect(labels(centerChat)).toEqual(["Close Chat"]);
    expect(centerChat.at(-1)).toEqual({ kind: "item", label: "Close Chat", command: LAYOUT_COMMANDS.tabClose, args: { tab: "center-chat" } });
    expect(labels(containerMenu(layout, "page:/usage"))).toEqual([
        "Hide Usage", "Move to Sidebar", "Move to Right Pane", "Move to Panel", "Reset Location",
    ]);
    expect(labels(tabMenu(layout, "tab.2", "Usage", true))).toEqual([
        "Move to center", "Close Usage", "Hide Usage", "Move to Sidebar", "Move to Right Pane", "Move to Panel", "Reset Location",
    ]);
});

test("a right-pane tab's menu closes the tab, then offers its container's menu", () => {
    const state = reduceLayout(reduceLayout(defaultLayout(), { type: "openTab", container: "c.vera" }, REGISTRY), { type: "openTab", container: "c.vera" }, REGISTRY);
    const layout = resolveLayout(state, REGISTRY);
    const menu = tabMenu(layout, "tab.2");
    expect(menu[0]).toEqual({ kind: "item", label: "Close Vera", command: LAYOUT_COMMANDS.tabClose, args: { tab: "tab.2" } });
    expect(menu[1]).toEqual({ kind: "separator" });
    expect(labels(menu)).toContain("Hide Vera");
    expect(labels(menu)).toContain("Move to Panel");
    expect(labels(tabMenu(layout, "tab.2", "Docs page"))[0]).toBe("Close Docs page");
    expect(tabMenu(layout, "tab.9")).toEqual([]);
});

test("a movable tab menu offers a guarded move action", () => {
    const state = reduceLayout(defaultLayout(), { type: "openTab", container: "c.vera" }, REGISTRY);
    const layout = resolveLayout(state, REGISTRY);
    expect(tabMenu(layout, "tab.1", "Vera", true)[0]).toMatchObject({ kind: "item", label: "Move to center", command: MOVE_TAB_TO_CENTER, args: { tab: "tab.1" }, disabled: false });
    expect(tabMenu(layout, "tab.1", "Vera", false)[0]).toMatchObject({ disabled: true });
    expect(labels(tabMenu(layout, "tab.1", "Vera"))).not.toContain("Move to center");
});

test("the right pane's switcher menu lists its containers, checked while shown", () => {
    const closed = resolveLayout(defaultLayout(), REGISTRY);
    expect(labels(containerMenu(closed, "c.vera"))).not.toContain("Close Vera");
    expect(switcherMenu(closed, "rightPane")).toEqual([
        { kind: "item", label: "Vera", command: LAYOUT_COMMANDS.containerHide, args: { container: "c.vera" }, checked: true },
    ]);
    const hidden = resolveLayout(reduceLayout(defaultLayout(), { type: "setContainerHidden", container: "c.vera", hidden: true }, REGISTRY), REGISTRY);
    expect(switcherMenu(hidden, "rightPane")).toEqual([
        { kind: "item", label: "Vera", command: LAYOUT_COMMANDS.containerShow, args: { container: "c.vera" }, checked: false },
    ]);
});

test("menus for ids that are not registered are empty", () => {
    const layout = resolveLayout(defaultLayout(), REGISTRY);
    expect(viewMenu(layout, "nope")).toEqual([]);
    expect(containerMenu(layout, "nope")).toEqual([]);
});

test("@core each theme has a command that applies that theme, and disposing removes them", () => {
    const registry = new CommandRegistry();
    const applied: ThemeChoice[] = [];
    const dispose = registerThemeCommands(registry, (name) => applied.push(name));
    expect(Object.keys(THEME_COMMANDS).sort()).toEqual([...THEME_NAMES].sort());
    for (const name of THEME_NAMES) expect(registry.execute(THEME_COMMANDS[name])).toBe(true);
    expect(applied).toEqual([...THEME_NAMES]);
    expect(registry.list().map((command) => command.id).sort()).toEqual(Object.values(THEME_COMMANDS).sort());
    dispose();
    expect(registry.list()).toEqual([]);
});

test("@core a hidden command leaves the list the palette reads but still runs", () => {
    const registry = new CommandRegistry();
    const ran: string[] = [];
    registry.register({ id: "a.shown", title: "Shown", run: () => ran.push("shown") });
    registry.register({ id: "a.hidden", title: "Hidden", run: () => ran.push("hidden") });
    registry.setHidden(new Set(["a.hidden"]));
    expect(registry.list().map((command) => command.id)).toEqual(["a.shown"]);
    expect(registry.isHidden("a.hidden")).toBe(true);
    expect(registry.isHidden("a.shown")).toBe(false);
    expect(registry.has("a.hidden")).toBe(true);
    expect(registry.execute("a.hidden")).toBe(true);
    expect(ran).toEqual(["hidden"]);
    registry.setHidden(new Set());
    expect(registry.list().map((command) => command.id)).toEqual(["a.shown", "a.hidden"]);
});

async function withCloseDocument(run: (window: Window, registry: CommandRegistry, actions: LayoutAction[]) => Promise<void>): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", { value: window.document, configurable: true });
    const registry = new CommandRegistry();
    const actions: LayoutAction[] = [];
    const dispose = registerLayoutCommands(registry, (action) => actions.push(action));
    try {
        await run(window, registry, actions);
    } finally {
        dispose();
        await window.happyDOM.close();
        if (saved === undefined) delete (globalThis as { document?: unknown }).document;
        else Object.defineProperty(globalThis, "document", saved);
    }
}

async function settleClose(): Promise<void> {
    for (let index = 0; index < 6; index++) await Promise.resolve();
}

test("@core Close Tab asks the innermost focused view first and falls back to the active tab", async () => {
    await withCloseDocument(async (window, registry, actions) => {
        const outer = window.document.createElement("div");
        const inner = window.document.createElement("div");
        const leaf = window.document.createElement("button");
        inner.append(leaf);
        outer.append(inner);
        window.document.body.append(outer);
        const calls: string[] = [];
        const stopOuter = registerFocusedTabClose(outer as unknown as HTMLElement, () => { calls.push("outer"); return true; });
        const stopInner = registerFocusedTabClose(inner as unknown as HTMLElement, () => { calls.push("inner"); return false; });
        try {
            expect(focusedTabClose(window.document.createElement("div") as unknown as Element)).toBeUndefined();
            expect(focusedTabClose(null)).toBeUndefined();
            await focusedTabClose(leaf as unknown as Element)!();
            expect(calls).toEqual(["inner"]);
            leaf.focus();
            registry.execute(LAYOUT_COMMANDS.closeTab);
            await settleClose();
            expect(actions).toEqual([{ type: "closeActiveTab" }]);
            stopInner();
            registry.execute(LAYOUT_COMMANDS.closeTab);
            await settleClose();
            expect(actions).toEqual([{ type: "closeActiveTab" }]);
            expect(calls).toEqual(["inner", "inner", "outer"]);
        } finally {
            stopInner();
            stopOuter();
        }
    });
});

test("@core Close Tab for a named pane leaves the focused view alone", async () => {
    await withCloseDocument(async (window, registry, actions) => {
        const right = window.document.createElement("div");
        right.setAttribute("data-placement", "rightPane");
        const leaf = window.document.createElement("button");
        right.append(leaf);
        window.document.body.append(right);
        let closed = 0;
        const stop = registerFocusedTabClose(right as unknown as HTMLElement, () => { closed += 1; return true; });
        try {
            leaf.focus();
            registry.execute(LAYOUT_COMMANDS.closeTab, { area: "center" });
            await settleClose();
            expect(actions).toEqual([{ type: "closeActiveTab", area: "center" }]);
            expect(closed).toBe(0);
        } finally {
            stop();
        }
    });
});

test("@core Close Tab targets either pane header or portaled content", async () => {
    await withCloseDocument(async (window, registry, actions) => {
        const center = window.document.createElement("section");
        center.setAttribute("data-content-area", "center");
        const centerTab = window.document.createElement("button");
        center.append(centerTab);
        const centerContent = window.document.createElement("div");
        centerContent.setAttribute("data-placement", "center");
        const composer = window.document.createElement("textarea");
        centerContent.append(composer);
        const right = window.document.createElement("section");
        right.setAttribute("data-content-area", "rightPane");
        const rightTab = window.document.createElement("button");
        right.append(rightTab);
        const rightContent = window.document.createElement("div");
        rightContent.setAttribute("data-placement", "rightPane");
        const rightInput = window.document.createElement("input");
        rightContent.append(rightInput);
        const outside = window.document.createElement("button");
        window.document.body.append(center, centerContent, right, rightContent, outside);

        for (const element of [centerTab, composer, rightTab, rightInput, outside]) {
            element.focus();
            registry.execute(LAYOUT_COMMANDS.closeTab);
        }
        expect(actions).toEqual([
            { type: "closeActiveTab", area: "center" },
            { type: "closeActiveTab", area: "center" },
            { type: "closeActiveTab", area: "rightPane" },
            { type: "closeActiveTab", area: "rightPane" },
            { type: "closeActiveTab" },
        ]);
    });
});

test("@core Close Tab remembers nonfocusable clicks in either pane", async () => {
    await withCloseDocument(async (window, registry, actions) => {
        const center = window.document.createElement("div");
        center.setAttribute("data-placement", "center");
        const composer = window.document.createElement("textarea");
        const transcript = window.document.createElement("div");
        center.append(composer, transcript);
        const right = window.document.createElement("div");
        right.setAttribute("data-placement", "rightPane");
        const rightBody = window.document.createElement("div");
        right.append(rightBody);
        const outside = window.document.createElement("div");
        window.document.body.append(center, right, outside);

        composer.focus();
        transcript.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
        composer.blur();
        expect(window.document.activeElement).toBe(window.document.body);
        registry.execute(LAYOUT_COMMANDS.closeTab);
        rightBody.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
        registry.execute(LAYOUT_COMMANDS.closeTab);
        outside.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
        registry.execute(LAYOUT_COMMANDS.closeTab);
        expect(actions).toEqual([
            { type: "closeActiveTab", area: "center" },
            { type: "closeActiveTab", area: "rightPane" },
            { type: "closeActiveTab" },
        ]);
    });
});

test("@core Close Tab keeps the pane after removal without reusing stale nested closers", async () => {
    await withCloseDocument(async (window, registry, actions) => {
        const pane = window.document.createElement("div");
        pane.setAttribute("data-placement", "center");
        const editor = window.document.createElement("div");
        const input = window.document.createElement("input");
        editor.append(input);
        pane.append(editor);
        window.document.body.append(pane);
        let calls = 0;
        const stop = registerFocusedTabClose(editor as unknown as HTMLElement, () => { calls++; return false; });
        try {
            input.focus();
            registry.execute(LAYOUT_COMMANDS.closeTab);
            await settleClose();
            expect(calls).toBe(1);
            registry.execute(LAYOUT_COMMANDS.closeTab);
            input.blur();
            pane.remove();
            await settleClose();
            expect(calls).toBe(1);
            registry.execute(LAYOUT_COMMANDS.closeTab);
            await settleClose();
            expect(calls).toBe(1);
            expect(actions).toEqual([
                { type: "closeActiveTab", area: "center" },
                { type: "closeActiveTab", area: "center" },
                { type: "closeActiveTab", area: "center" },
            ]);
        } finally {
            stop();
        }
    });
});

test("@core Close Tab preserves nested handling and captures each pane before an async fallback", async () => {
    await withCloseDocument(async (window, registry, actions) => {
        const outside = window.document.createElement("button");
        window.document.body.append(outside);
        for (const area of ["center", "rightPane"] as const) {
            const pane = window.document.createElement("div");
            pane.setAttribute("data-placement", area);
            const editor = window.document.createElement("div");
            const input = window.document.createElement("input");
            const nonfocusable = window.document.createElement("div");
            editor.append(input, nonfocusable);
            pane.append(editor);
            window.document.body.append(pane);
            let calls = 0;
            const stopHandled = registerFocusedTabClose(editor as unknown as HTMLElement, () => { calls++; return true; });
            input.focus();
            nonfocusable.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
            input.blur();
            registry.execute(LAYOUT_COMMANDS.closeTab);
            await settleClose();
            expect(calls).toBe(1);
            expect(actions).toHaveLength(area === "center" ? 0 : 1);
            stopHandled();

            let finish: ((closed: boolean) => void) | undefined;
            const stopPending = registerFocusedTabClose(editor as unknown as HTMLElement, () => new Promise((resolve) => { finish = resolve; }));
            try {
                input.focus();
                registry.execute(LAYOUT_COMMANDS.closeTab);
                await Promise.resolve();
                outside.focus();
                finish!(false);
                await settleClose();
                expect(actions.at(-1)).toEqual({ type: "closeActiveTab", area });
            } finally {
                stopPending();
            }
        }
    });
});
