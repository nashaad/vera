import { LOCATION_TITLES, LOCATIONS, type LocationId } from "../layout/model.ts";
import { findContainer, findView, type ResolvedLayout } from "../layout/resolve.ts";
import { GENERIC_PAGE_KIND } from "../pagepane/kinds.ts";
import { ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../pages/pane-route.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { LAYOUT_COMMANDS } from "./layout-commands.ts";

export type MenuEntry =
    | { readonly kind: "separator" }
    | {
        readonly kind: "item";
        readonly label: string;
        readonly command: string;
        readonly args?: unknown;
        readonly checked?: boolean;
        readonly disabled?: boolean;
        // A right-hand note, such as a setting's current value.
        readonly hint?: string;
        // Longer wording a pointer can reveal without widening the menu.
        readonly title?: string;
        // The same wording for assistive technology when a tooltip is not enough.
        readonly description?: string;
        readonly swatch?: string;
        readonly icon?: "quote" | "rewind";
        // A second line under the label.
        readonly detail?: string;
        // Marks an item that deletes something.
        readonly danger?: boolean;
    };

const SEPARATOR: MenuEntry = { kind: "separator" };

function item(label: string, command: string, args?: unknown, extra: { checked?: boolean; disabled?: boolean } = {}): MenuEntry {
    return { kind: "item", label, command, args, ...extra };
}

// The menu on a view header.
export function viewMenu(layout: ResolvedLayout, viewId: string): readonly MenuEntry[] {
    const view = findView(layout, viewId);
    const container = view === undefined ? undefined : findContainer(layout, view.container);
    if (view === undefined || container === undefined || viewId === GENERIC_PAGE_KIND) return [];
    const entries: MenuEntry[] = [];
    if (container.views.length > 1) {
        for (const sibling of container.views) {
            entries.push(item(
                sibling.title,
                sibling.hidden ? LAYOUT_COMMANDS.viewShow : LAYOUT_COMMANDS.viewHide,
                { view: sibling.id },
                { checked: !sibling.hidden },
            ));
        }
        entries.push(SEPARATOR);
    }
    entries.push(item(`Hide ${view.title}`, LAYOUT_COMMANDS.viewHide, { view: view.id }), SEPARATOR);
    for (const location of LOCATIONS) {
        const alone = container.generated && container.views.length === 1 && container.location === location;
        entries.push(item(
            `Move to ${LOCATION_TITLES[location]}`,
            LAYOUT_COMMANDS.viewMoveTo,
            { view: view.id, location },
            { disabled: alone },
        ));
    }
    if (container.views.length > 1) {
        entries.push(item("Move to New Container", LAYOUT_COMMANDS.viewMoveTo, { view: view.id, location: container.location }));
    }
    const targets = layout.containers.filter((other) => other.shown && other.id !== container.id && other.id !== GENERIC_PAGE_KIND && other.id !== ROUTE_PANE_KIND && other.id !== SETTINGS_PANE_KIND);
    if (targets.length > 0) entries.push(SEPARATOR);
    for (const target of targets) {
        entries.push(item(
            `Move to ${target.title} (${LOCATION_TITLES[target.location]})`,
            LAYOUT_COMMANDS.viewMoveTo,
            { view: view.id, container: target.id },
        ));
    }
    entries.push(SEPARATOR, item("Reset Location", LAYOUT_COMMANDS.viewReset, { view: view.id }));
    return entries;
}

// The menu on a container's icon or tab.
export function containerMenu(layout: ResolvedLayout, containerId: string): readonly MenuEntry[] {
    const container = findContainer(layout, containerId);
    if (container === undefined) return [];
    const entries: MenuEntry[] = [item(`Hide ${container.title}`, LAYOUT_COMMANDS.containerHide, { container: container.id })];
    if (container.id === CORE_CONTAINERS.chat) return entries;
    entries.push(SEPARATOR);
    for (const location of LOCATIONS) {
        entries.push(item(
            `Move to ${LOCATION_TITLES[location]}`,
            LAYOUT_COMMANDS.containerMoveTo,
            { container: container.id, location },
            { disabled: location === container.location },
        ));
    }
    entries.push(SEPARATOR, item("Reset Location", LAYOUT_COMMANDS.containerReset, { container: container.id }));
    return entries;
}

export const MOVE_TAB_TO_CENTER = "content.moveToCenter";
export const MOVE_TAB_TO_SIDE = "content.moveToSide";

export function tabMenu(layout: ResolvedLayout, tabId: string, title?: string, moveToCenter?: boolean, area: "center" | "rightPane" = "rightPane"): readonly MenuEntry[] {
    const tab = layout.panes[area].tabs.find((candidate) => candidate.id === tabId);
    if (tab === undefined) return [];
    const move = moveToCenter === undefined ? [] : [item("Move to center", MOVE_TAB_TO_CENTER, { tab: tab.id }, { disabled: !moveToCenter }), SEPARATOR];
    if (tab.container.id === GENERIC_PAGE_KIND || tab.route !== undefined) return [...move, item(`Close ${title ?? tab.container.title}`, LAYOUT_COMMANDS.tabClose, { tab: tab.id })];
    return [
        ...move,
        item(`Close ${title ?? tab.container.title}`, LAYOUT_COMMANDS.tabClose, { tab: tab.id }),
        SEPARATOR,
        ...containerMenu(layout, tab.container.id),
    ];
}

// The menu on a switcher's empty area: every container placed there. A check means the container is shown.
export function switcherMenu(layout: ResolvedLayout, location: LocationId): readonly MenuEntry[] {
    return layout.locations[location].all.filter((container) => container.id !== GENERIC_PAGE_KIND && container.id !== ROUTE_PANE_KIND && container.id !== SETTINGS_PANE_KIND).map((container) => item(
        container.title,
        container.shown ? LAYOUT_COMMANDS.containerHide : LAYOUT_COMMANDS.containerShow,
        { container: container.id },
        { checked: container.shown },
    ));
}
