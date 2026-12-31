import type { PageKind, Route, RouterAction } from "../pages/routes.ts";
import { sessionSearchFocus, settingsSearchFocus } from "../pages/focusSearch.ts";
import { clearProjectView, projectViewState } from "../projects/selection.ts";
import { togglePagePin } from "../state/usePins.ts";
import { FIND_CLOSE_COMMAND } from "./keys.ts";
import type { CommandRegistry } from "./registry.ts";

export const NAVIGATION_COMMANDS = {
    newChat: "go.newChat",
    search: "go.search",
    projects: "go.projects",
    work: "go.work",
    customize: "go.customize",
    library: "go.library",
    settings: "go.settings",
    devices: "go.devices",
    tour: "go.tour",
    coverage: "go.coverage",
    back: "go.back",
    forward: "go.forward",
} as const;

// Takes a page key, "<extension id>/<page id>".
export const TOGGLE_PAGE_PIN_COMMAND = "pages.togglePin";

const PAGES: ReadonlyArray<readonly [string, string, PageKind]> = [
    [NAVIGATION_COMMANDS.newChat, "New Chat", "home"],
    [NAVIGATION_COMMANDS.search, "Search", "search"],
    [NAVIGATION_COMMANDS.projects, "Projects", "projects"],
    [NAVIGATION_COMMANDS.work, "Work", "work"],
    [NAVIGATION_COMMANDS.customize, "Plugins", "customize"],
    [NAVIGATION_COMMANDS.library, "Library", "library"],
    [NAVIGATION_COMMANDS.settings, "Settings", "settings"],
    [NAVIGATION_COMMANDS.devices, "Devices", "devices"],
    [NAVIGATION_COMMANDS.tour, "Tour", "tour"],
    [NAVIGATION_COMMANDS.coverage, "Coverage", "coverage"],
];

// The preload leaves the bridge out when the extension that owns projects is off.
function hasProjects(): boolean {
    return globalThis.window?.veraDesktop?.projects !== undefined;
}

export function closeFindOnSearchEntry(registry: CommandRegistry, previous: Route["kind"], current: Route["kind"]): void {
    if (previous !== "search" && current === "search") registry.execute(FIND_CLOSE_COMMAND);
}

export function registerNavigationCommands(
    registry: CommandRegistry,
    dispatch: (action: RouterAction) => void,
): () => void {
    const disposers = [
        ...PAGES.filter(([, , kind]) => kind !== "projects" || hasProjects()).map(([id, title, kind]) => registry.register({
            id,
            title,
            run: () => {
                if (id === NAVIGATION_COMMANDS.settings) settingsSearchFocus.request();
                if (id === NAVIGATION_COMMANDS.search) {
                    registry.execute(FIND_CLOSE_COMMAND);
                    sessionSearchFocus.request();
                }
                // A project without a coordinator stays open on Home, so the command has to drop its view itself.
                if (id === NAVIGATION_COMMANDS.newChat && projectViewState()?.coordinatorless === true) clearProjectView();
                dispatch({ type: "navigate", route: { kind } });
            },
        })),
        registry.register({
            id: TOGGLE_PAGE_PIN_COMMAND,
            title: "Pin or Unpin Page",
            needsArgs: true,
            run: (key) => {
                if (typeof key === "string") togglePagePin(key);
            },
        }),
        registry.register({ id: NAVIGATION_COMMANDS.back, title: "Back", run: () => dispatch({ type: "back" }) }),
        registry.register({ id: NAVIGATION_COMMANDS.forward, title: "Forward", run: () => dispatch({ type: "forward" }) }),
    ];
    return () => {
        for (const dispose of disposers) dispose();
    };
}
