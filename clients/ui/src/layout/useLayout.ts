import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { chatTabs } from "../chat/store.ts";
import { visibleBrowserTab } from "../browser/visibility.ts";
import { CommandRegistry } from "../commands/registry.ts";
import { LAYOUT_COMMANDS } from "../commands/layout-commands.ts";
import { promptShown } from "../overlays/sheetStack.ts";
import { registerReloadPage } from "../commands/reload-page.ts";
import { registerOverlayCommands } from "../commands/overlay-commands.ts";
import { registerConfigFileCommands } from "../commands/config-file-commands.ts";
import { configFileOpen } from "../overlays/store.ts";
import { registerSessionCommands } from "../commands/session-commands.ts";
import { registerThemeCommands } from "../commands/theme-commands.ts";
import { registerExtensionCommands } from "../extensions/commands.ts";
import { runExtensionCommand } from "../extensions/run-command.ts";
import { useDesktopExtensions } from "../extensions/useExtensionOn.ts";
import { useLoadedProjects } from "../projects/store.ts";
import { projectCoordinatorIds } from "../projects/threadRows.ts";
import { ContributionRegistry } from "../registry/contributions.ts";
import { registerCoreContributions, registerPaneKind, type PaneKind } from "../registry/core.ts";
import { switchTheme } from "../theme/activate.ts";
import { showToast } from "../overlays/toasts.ts";
import { useImportedThemes } from "../theme/useImportedThemes.ts";
import { parseCenterTabsConfig } from "./center-config.ts";
import { centerTabsPolicy } from "./center-tabs.ts";
import { defaultLayout, type LayoutState } from "./model.ts";
import { createLayoutSaver } from "./persist.ts";
import { restoreSavedLayout } from "./restore.ts";
import { forSave } from "./saved.ts";
import { type LayoutAction } from "./reducer.ts";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction, type WorkbenchState } from "../workbench/state.ts";
import { reconcileWindowFill, windowFillTarget } from "../workbench/window-fill.ts";
import { readStoredSessionRoute } from "../pages/session-storage.ts";
import { currentRoute } from "../pages/routes.ts";
import { resolveLayout, type ResolvedLayout } from "./resolve.ts";

const SAVE_DELAY_MS = 400;
const NO_KINDS: readonly PaneKind[] = [];

function runFromCommand(command: string): void {
    void runExtensionCommand(command, (report) => showToast(report.message, report.ok ? "success" : "danger"));
}

export interface LayoutController {
    // False until the saved layout has been read; nothing is drawn or saved before then.
    readonly loaded: boolean;
    readonly layout: ResolvedLayout;
    readonly workbench: WorkbenchState;
    readonly restoredSessionId: string | undefined;
    readonly dispatchWorkbench: (action: WorkbenchAction) => void;
    readonly getWorkbench: () => WorkbenchState;
    readonly proposeWorkbench: (action: WorkbenchAction) => WorkbenchState;
    readonly dispatch: (action: LayoutAction) => void;
    readonly run: (command: string, args?: unknown) => void;
    // Other parts of the window register their own commands here.
    readonly commands: CommandRegistry;
}

interface Services {
    readonly contributions: ContributionRegistry;
    readonly commands: CommandRegistry;
}

function createServices(): Services {
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    return { contributions, commands: new CommandRegistry(promptShown) };
}

// `unavailable` names the containers the show flags turn off; they are left out of the layout, not removed from it.
// `extraKinds` are pane kinds known only at run time; the array must keep its identity while the kinds do.
export function useLayout(unavailable: ReadonlySet<string>, extraKinds: readonly PaneKind[] = NO_KINDS): LayoutController {
    const [services] = useState(createServices);
    const { contributions, commands } = services;
    useLayoutEffect(() => {
        const removers = extraKinds.map((kind) => registerPaneKind(contributions, kind));
        return () => {
            for (const remove of removers) remove();
        };
    }, [contributions, extraKinds]);
    // Set before paint so a pane that just turned off never draws once more.
    useLayoutEffect(() => contributions.setUnavailable(unavailable), [contributions, unavailable]);
    const [state, setState] = useState<WorkbenchState>(() => initialWorkbenchState(defaultLayout()));
    const stateRef = useRef(state);
    const [restoredSessionId, setRestoredSessionId] = useState<string | undefined>();
    const [loaded, setLoaded] = useState(false);
    // The state that came from disk or the last save, so loading alone never writes.
    const baseline = useRef<LayoutState>(state.layout);
    const chatEntries = useSyncExternalStore(chatTabs.subscribe, chatTabs.snapshot);
    const baselineChats = useRef(chatEntries);
    const centerConfig = useMemo(() => parseCenterTabsConfig(window.veraDesktop?.centerTabs), []);
    const loadedProjects = useLoadedProjects();
    // In a project while the center shows a project's coordinator chat; the window's project list stays loaded with the sidebar hidden.
    const centerTab = state.layout.panes.center.tabs.find((tab) => tab.id === state.layout.panes.center.active);
    const centerAgent = centerTab === undefined ? undefined : chatEntries.get(centerTab.id)?.agentId ?? centerTab.session?.agentId;
    const inProject = centerAgent !== undefined && projectCoordinatorIds(loadedProjects).has(centerAgent);
    useLayoutEffect(() => contributions.setCenterTabs(centerTabsPolicy(centerConfig, inProject)), [contributions, centerConfig, inProject]);
    // What was last written, so a change that saving leaves out, such as opening a Browser tab, writes nothing.
    const written = useRef<string | undefined>(undefined);
    const saver = useMemo(
        () => createLayoutSaver((layout) => window.veraDesktop?.saveLayout(layout), SAVE_DELAY_MS),
        [],
    );

    useEffect(() => {
        let cancelled = false;
        const bridge = window.veraDesktop;
        const read = bridge === undefined ? Promise.resolve(undefined) : bridge.loadLayout();
        read.catch(() => undefined).then((saved) => {
            if (cancelled) return;
            const session = readStoredSessionRoute();
            // A saved center is cut to the larger of the two limits, so a project never loses a tab it may keep.
            const layout = restoreSavedLayout(saved ?? defaultLayout(), Math.max(centerConfig.max, centerConfig.projectMax));
            const restored = initialWorkbenchState(layout, session, contributions.snapshot(), chatTabs.snapshot());
            baseline.current = restored.layout;
            baselineChats.current = chatTabs.snapshot();
            if (saved !== undefined) written.current = JSON.stringify(saved);
            stateRef.current = restored;
            setState(restored);
            const route = currentRoute(restored.router);
            setRestoredSessionId(route.kind === "session" && route.agentId === session?.agentId ? route.agentId : undefined);
            setLoaded(true);
        });
        return () => {
            cancelled = true;
        };
    }, [contributions, centerConfig]);

    useEffect(() => {
        if (!loaded || (state.layout === baseline.current && chatEntries === baselineChats.current)) return;
        baseline.current = state.layout;
        baselineChats.current = chatEntries;
        const toSave = forSave(state.layout, (container) => contributions.keepsTabsOut(container), chatEntries);
        const text = JSON.stringify(toSave);
        if (text === written.current) return;
        written.current = text;
        saver.schedule(toSave);
    }, [loaded, state, chatEntries, saver, contributions]);

    useEffect(() => {
        const flush = (): void => saver.flush();
        const onVisibility = (): void => {
            if (document.visibilityState === "hidden") flush();
        };
        window.addEventListener("pagehide", flush);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.removeEventListener("pagehide", flush);
            document.removeEventListener("visibilitychange", onVisibility);
            flush();
        };
    }, [saver]);

    const registry = useSyncExternalStore(
        contributions.subscribe.bind(contributions),
        contributions.snapshot.bind(contributions),
    );
    const layout = useMemo(() => resolveLayout(state.layout, registry), [state.layout, registry]);

    const getWorkbench = useCallback((): WorkbenchState => stateRef.current, []);
    const proposeWorkbench = useCallback((action: WorkbenchAction): WorkbenchState =>
        reduceWorkbench(stateRef.current, action, contributions.snapshot(), chatTabs.snapshot()), [contributions]);
    const dispatchWorkbench = useCallback((action: WorkbenchAction): void => {
        const next = proposeWorkbench(action);
        if (windowFillTarget() !== undefined) {
            reconcileWindowFill(resolveLayout(next.layout, contributions.snapshot()), action.type === "layout" ? action.action : undefined);
        }
        stateRef.current = next;
        setState(next);
    }, [proposeWorkbench, contributions]);
    const dispatch = useCallback((action: LayoutAction): void => {
        dispatchWorkbench({ type: "layout", action });
    }, [dispatchWorkbench]);

    const importedThemes = useImportedThemes();
    useEffect(() => registerThemeCommands(commands, switchTheme, importedThemes), [commands, importedThemes]);
    const extensions = useDesktopExtensions();
    useEffect(
        () => (extensions === undefined ? undefined : registerExtensionCommands(commands, extensions, runFromCommand)),
        [commands, extensions],
    );
    useEffect(() => registerReloadPage(commands), [commands]);
    useEffect(() => registerSessionCommands(commands), [commands]);
    useEffect(() => registerOverlayCommands(commands), [commands]);
    useEffect(() => registerConfigFileCommands(commands, window.veraDesktop !== undefined), [commands]);

    // Native menu items and shortcuts arrive as command events. A hidden command has no menu item,
    // so one that arrives is a shortcut for a part that is off.
    useEffect(() => window.veraDesktop?.onEvent((event) => {
        // The config editor is modal: a command behind it could drop its unsaved text. It takes save and find itself.
        if (event.type !== "command" || configFileOpen()) return;
        if (event.id === "page.reload.native") commands.execute("page.reload", "native");
        else if (event.id === "layout.previousTab.native" || event.id === "layout.nextTab.native" || event.id === "layout.reopenTab.native"
            || event.id === "layout.closeTab.native") {
            const id = event.id.slice(0, -".native".length);
            if (commands.isHidden(id)) return;
            const current = resolveLayout(stateRef.current.layout, contributions.snapshot());
            const tab = visibleBrowserTab(current, current.locations.rightPane.visible);
            const area = tab === undefined ? undefined : (["center", "rightPane"] as const).find((candidate) => current.panes[candidate].activeTab?.id === tab);
            // The page has the keyboard, so the right pane is what has focus, wherever the window's was.
            if (area === "rightPane") commands.execute(LAYOUT_COMMANDS.focusRightPane);
            if (area !== undefined) commands.execute(id, { area });
        } else if (!commands.isHidden(event.id)) commands.execute(event.id, event.findTarget);
    }), [commands, contributions]);

    const run = useCallback((command: string, args?: unknown): void => {
        commands.execute(command, args);
    }, [commands]);

    return { loaded, layout, workbench: state, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, dispatch, run, commands };
}
