import type { ChatEntry } from "../chat/store.ts";
import { parsePaneRoute, ROUTE_PANE_KIND, SETTINGS_PANE_KIND } from "../pages/pane-route.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import {
    clampSize,
    CONTENT_AREAS,
    type ContentPaneState,
    defaultLayout,
    isLocationId,
    type GeneratedContainer,
    type LayoutState,
    type LocationId,
    LOCATIONS,
    MAX_TABS,
    type PaneTab,
    type PaneItem,
    type SavedTabSession,
    type SidebarFolds,
} from "./model.ts";
import { dropTabs, highestTabNumber } from "./tabs.ts";
import { withoutRoom } from "./room.ts";
import { parsePageAreas } from "./page-areas.ts";
import { endPreview } from "./preview.ts";

// Caps keep a damaged or hostile file from growing the layout without bound.
const MAX_IDS = 512;
const MAX_ID_LENGTH = 256;
const MAX_TITLE_LENGTH = 128;
const MAX_SESSION_TITLE_LENGTH = 4096;
const MAX_FOLDER_LENGTH = 16384;

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

function idOf(value: unknown): string | undefined {
    return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH ? value : undefined;
}

function idList(value: unknown): readonly string[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    for (const entry of value) {
        const id = idOf(entry);
        if (id !== undefined && seen.size < MAX_IDS) seen.add(id);
    }
    return [...seen];
}

function entries(value: unknown): Array<[string, unknown]> {
    const source = record(value);
    return source === undefined ? [] : Object.entries(source).slice(0, MAX_IDS);
}

function savedSession(value: unknown): SavedTabSession | undefined {
    const saved = record(value);
    if (saved === undefined || (saved.kind !== "session" && saved.kind !== "help" && saved.kind !== "sidekick")) return undefined;
    const primary = saved.kind === "sidekick" ? idOf(saved.primary) : undefined;
    if (saved.kind === "sidekick" && primary === undefined) return undefined;
    const agentId = idOf(saved.agentId);
    if (agentId === undefined || typeof saved.title !== "string" || saved.title.length > MAX_SESSION_TITLE_LENGTH) return undefined;
    if (saved.folder !== undefined && (typeof saved.folder !== "string" || saved.folder.length > MAX_FOLDER_LENGTH)) return undefined;
    if (typeof saved.chat !== "boolean") return undefined;
    return {
        kind: saved.kind,
        ...(primary === undefined ? {} : { primary }),
        agentId,
        title: saved.title,
        ...(typeof saved.folder === "string" ? { folder: saved.folder } : {}),
        chat: saved.chat,
    };
}

function savedItem(value: unknown): PaneItem | undefined {
    const item = record(value);
    if (typeof item?.type !== "string" || item.type.length === 0 || item.type.length > 200
        || typeof item.id !== "string" || item.id.length === 0 || item.id.length > 2048) return undefined;
    return { type: item.type, id: item.id };
}

interface ParsedTabs {
    readonly tabs: readonly PaneTab[];
    readonly recentTabs: readonly string[];
    readonly tabSeq: number;
    // The id of the pane's active tab.
    readonly active: string | undefined;
}

// A layout saved before the pane had tabs names its active right-pane container, which opens as one tab.
// With nothing active it loads with no tabs.
function parseTabs(source: Record<string, unknown>, savedActive: string | undefined, seen: Set<string> = new Set(), rightPane = false): ParsedTabs {
    if (!Array.isArray(source.tabs)) {
        if (savedActive === undefined) return { tabs: [], recentTabs: [], tabSeq: 0, active: undefined };
        let seq = 1;
        while (seen.has(`tab.${seq}`)) seq++;
        const id = `tab.${seq}`;
        seen.add(id);
        return { tabs: [{ id, container: savedActive }], recentTabs: [id], tabSeq: seq, active: id };
    }
    const tabs: PaneTab[] = [];
    let nonChatCount = 0;
    for (const entry of source.tabs) {
        const saved = record(entry);
        const id = idOf(saved?.id);
        const container = idOf(saved?.container);
        if (id === undefined || container === undefined || (container !== CORE_CONTAINERS.chat && nonChatCount >= MAX_TABS)) continue;
        if (seen.has(id)) continue;
        const route = container === ROUTE_PANE_KIND || container === SETTINGS_PANE_KIND ? parsePaneRoute(saved?.route) : undefined;
        if (container === ROUTE_PANE_KIND && (route === undefined || route.kind === "settings")) continue;
        if (container === SETTINGS_PANE_KIND && (rightPane || route?.kind !== "settings")) continue;
        seen.add(id);
        if (container !== CORE_CONTAINERS.chat) nonChatCount += 1;
        const session = container === CORE_CONTAINERS.chat ? savedSession(saved?.session) : undefined;
        const item = savedItem(saved?.item);
        tabs.push({
            id,
            container,
            ...(container === CORE_CONTAINERS.chat && saved?.restoreSession === true ? { restoreSession: true as const } : {}),
            ...(session === undefined ? {} : { session }),
            ...(route === undefined ? {} : { route }),
            ...(item === undefined ? {} : { item }),
        });
    }
    const ids = new Set(tabs.map((tab) => tab.id));
    const recentTabs = idList(source.recentTabs).filter((id) => ids.has(id));
    const savedSeq = typeof source.tabSeq === "number" && Number.isSafeInteger(source.tabSeq) && source.tabSeq > 0 ? source.tabSeq : 0;
    return {
        tabs,
        recentTabs,
        tabSeq: Math.max(savedSeq, highestTabNumber(tabs)),
        active: tabs.some((tab) => tab.id === savedActive) ? savedActive : undefined,
    };
}

// What is written to disk: tabs of kinds that do not survive a restart are left out, and the pane's
// active tab moves to a neighbour when it was one of them.
export function forSave(
    unsaved: LayoutState,
    transient: (container: string) => boolean,
    entries: ReadonlyMap<string, ChatEntry> = new Map(),
): LayoutState {
    const state = withoutRoom(endPreview(unsaved));
    const sessions = new Map<string, SavedTabSession>();
    for (const tab of CONTENT_AREAS.flatMap((area) => state.panes[area].tabs)) {
        if (tab.container !== CORE_CONTAINERS.chat) continue;
        const entry = entries.get(tab.id);
        if (entry?.kind === "help" && entry.helpConfirmed !== true) continue;
        const session = savedSession(entry ?? tab.session);
        if (session !== undefined) sessions.set(tab.id, session);
    }
    const withoutTransient = dropTabs(state, (tab) => tab.container === CORE_CONTAINERS.chat
        ? !sessions.has(tab.id)
        : transient(tab.container));
    if (sessions.size === 0) return withoutTransient;
    const panes = { ...withoutTransient.panes };
    for (const area of CONTENT_AREAS) {
        const pane = panes[area];
        panes[area] = { ...pane, tabs: pane.tabs.map((tab) => {
            const session = sessions.get(tab.id);
            return session === undefined ? tab : { ...tab, session };
        }) };
    }
    return { ...withoutTransient, panes };
}

function savedSidebarFolds(value: unknown, fallback: SidebarFolds): SidebarFolds {
    const saved = record(value);
    if (saved === undefined) return fallback;
    return {
        ...(Array.isArray(saved.expandedProjects) ? { expandedProjects: idList(saved.expandedProjects) } : {}),
        projectsCollapsed: saved.projectsCollapsed === true,
        closedSections: Array.isArray(saved.closedSections) ? idList(saved.closedSections) : fallback.closedSections,
    };
}

// Returns undefined when the value is not a layout this build can read. Fields that are
// wrong inside a readable layout fall back to their defaults one by one.
export function parseLayout(value: unknown): LayoutState | undefined {
    const source = record(value);
    if (source === undefined || (source.version !== 1 && source.version !== 2)) return undefined;
    const base = defaultLayout();

    const locations = { ...base.locations };
    const savedLocations = record(source.locations);
    for (const location of LOCATIONS) {
        const saved = record(savedLocations?.[location]);
        if (saved === undefined) continue;
        const active = idOf(saved.active);
        locations[location] = {
            visible: typeof saved.visible === "boolean" ? saved.visible : base.locations[location].visible,
            size: typeof saved.size === "number" && Number.isFinite(saved.size)
                ? clampSize(location, saved.size)
                : base.locations[location].size,
            ...(active === undefined ? {} : { active }),
        };
    }

    const containerLocation: Record<string, LocationId> = {};
    for (const [id, location] of entries(source.containerLocation)) {
        if (idOf(id) === undefined || !isLocationId(location)) continue;
        if (id === CORE_CONTAINERS.chat && location !== "rightPane") continue;
        containerLocation[id] = location;
    }

    const containerOrder = { ...base.containerOrder };
    const savedOrder = record(source.containerOrder);
    for (const location of LOCATIONS) {
        const order = idList(savedOrder?.[location]);
        containerOrder[location] = location === "rightPane" ? order : order.filter((id) => id !== CORE_CONTAINERS.chat);
        if (location !== "rightPane" && locations[location].active === CORE_CONTAINERS.chat) {
            const { active: _chat, ...rest } = locations[location];
            locations[location] = rest;
        }
    }

    const viewContainer: Record<string, string> = {};
    for (const [id, container] of entries(source.viewContainer)) {
        const target = idOf(container);
        if (idOf(id) !== undefined && target !== undefined) viewContainer[id] = target;
    }

    const viewOrder: Record<string, readonly string[]> = {};
    for (const [id, list] of entries(source.viewOrder)) {
        if (idOf(id) !== undefined) viewOrder[id] = idList(list);
    }

    const generated: Record<string, GeneratedContainer> = {};
    for (const [id, container] of entries(source.generated)) {
        const saved = record(container);
        if (idOf(id) === undefined || saved === undefined) continue;
        if (typeof saved.title !== "string" || typeof saved.icon !== "string") continue;
        generated[id] = { title: saved.title.slice(0, MAX_TITLE_LENGTH), icon: saved.icon.slice(0, MAX_ID_LENGTH) };
        if (containerLocation[id] === undefined && isLocationId(saved.location)
            && (id !== CORE_CONTAINERS.chat || saved.location === "rightPane")) containerLocation[id] = saved.location;
    }

    const seen = new Set<string>();
    const savedPanes = record(source.panes);
    let center: ParsedTabs;
    let right: ParsedTabs;
    if (source.version === 1) {
        const savedCenter = record(source.center);
        center = parseTabs({ tabs: savedCenter === undefined ? [] : [savedCenter] }, idOf(savedCenter?.id), seen);
        right = parseTabs(source, locations.rightPane.active, seen, true);
    } else {
        const centerSource = record(savedPanes?.center) ?? {};
        const rightSource = record(savedPanes?.rightPane) ?? {};
        center = parseTabs({ tabs: centerSource.tabs ?? [] }, idOf(centerSource.active), seen);
        right = parseTabs({ tabs: rightSource.tabs ?? [] }, idOf(rightSource.active), seen, true);
    }
    const pane = (parsed: ParsedTabs): ContentPaneState => parsed.active === undefined
        ? { tabs: parsed.tabs }
        : { tabs: parsed.tabs, active: parsed.active };
    const ids = new Set([...center.tabs, ...right.tabs].map((tab) => tab.id));
    const recentTabs = idList(source.recentTabs ?? (source.version === 1 ? right.recentTabs : []))
        .filter((id) => ids.has(id)).slice(0, MAX_TABS * 2);
    const savedSeq = typeof source.tabSeq === "number" && Number.isSafeInteger(source.tabSeq) && source.tabSeq > 0 ? source.tabSeq : 0;
    const { active: _saved, ...rightLocation } = locations.rightPane;
    locations.rightPane = rightLocation;

    return {
        version: 2,
        locations,
        containerLocation,
        pageAreas: source.version === 2 ? parsePageAreas(source.pageAreas) : {},
        containerOrder,
        viewContainer,
        viewOrder,
        hiddenContainers: idList(source.hiddenContainers).filter((id) => id !== CORE_CONTAINERS.chat),
        panes: { center: pane(center), rightPane: pane(right) },
        recentTabs,
        tabSeq: Math.max(savedSeq, center.tabSeq, right.tabSeq),
        hiddenViews: idList(source.hiddenViews),
        collapsedViews: idList(source.collapsedViews),
        arcGroupCollapsed: source.arcGroupCollapsed === true,
        sidebarFolds: savedSidebarFolds(source.sidebarFolds, base.sidebarFolds),
        generated,
    };
}
