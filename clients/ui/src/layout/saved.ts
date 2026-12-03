import { isAnnexPath } from "../browser/address.ts";
import type { ChatEntry } from "../chat/store.ts";
import { pagePathOfKind } from "../pagepane/kinds.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import {
    clampSize,
    defaultLayout,
    isLocationId,
    type GeneratedContainer,
    type LayoutState,
    type LocationId,
    LOCATIONS,
    MAX_TABS,
    type PaneTab,
    type SavedTabSession,
} from "./model.ts";
import { dropTabs, highestTabNumber } from "./tabs.ts";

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
    if (saved === undefined || (saved.kind !== "session" && saved.kind !== "help")) return undefined;
    const agentId = idOf(saved.agentId);
    if (agentId === undefined || typeof saved.title !== "string" || saved.title.length > MAX_SESSION_TITLE_LENGTH) return undefined;
    if (saved.folder !== undefined && (typeof saved.folder !== "string" || saved.folder.length > MAX_FOLDER_LENGTH)) return undefined;
    if (typeof saved.chat !== "boolean") return undefined;
    return {
        kind: saved.kind,
        agentId,
        title: saved.title,
        ...(typeof saved.folder === "string" ? { folder: saved.folder } : {}),
        chat: saved.chat,
    };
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
function parseTabs(source: Record<string, unknown>, savedActive: string | undefined): ParsedTabs {
    if (!Array.isArray(source.tabs)) {
        if (savedActive === undefined) return { tabs: [], recentTabs: [], tabSeq: 0, active: undefined };
        return { tabs: [{ id: "tab.1", container: savedActive }], recentTabs: ["tab.1"], tabSeq: 1, active: "tab.1" };
    }
    const tabs: PaneTab[] = [];
    for (const entry of source.tabs) {
        const saved = record(entry);
        const id = idOf(saved?.id);
        const container = idOf(saved?.container);
        if (id === undefined || container === undefined || tabs.length >= MAX_TABS) continue;
        if (tabs.some((tab) => tab.id === id)) continue;
        const session = container === CORE_CONTAINERS.chat ? savedSession(saved?.session) : undefined;
        tabs.push({
            id,
            container,
            ...(container === CORE_CONTAINERS.chat && saved?.restoreSession === true ? { restoreSession: true as const } : {}),
            ...(session === undefined ? {} : { session }),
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

function isDurablePage(container: string): boolean {
    const path = pagePathOfKind(container);
    return path !== undefined && isAnnexPath(path) && !/[?#]/.test(path);
}

// What is written to disk: tabs of kinds that do not survive a restart are left out, and the pane's
// active tab moves to a neighbour when it was one of them.
export function forSave(
    state: LayoutState,
    transient: (container: string) => boolean,
    entries: ReadonlyMap<string, ChatEntry> = new Map(),
): LayoutState {
    const sessions = new Map<string, SavedTabSession>();
    for (const tab of state.tabs) {
        if (tab.container !== CORE_CONTAINERS.chat) continue;
        const entry = entries.get(tab.id);
        if (entry?.kind === "help" && entry.helpConfirmed !== true) continue;
        const session = savedSession(entry);
        if (session !== undefined) sessions.set(tab.id, session);
    }
    const withoutTransient = dropTabs(state, (tab) => tab.container === CORE_CONTAINERS.chat
        ? !sessions.has(tab.id)
        : transient(tab.container));
    const tabs = withoutTransient.tabs.map((tab) => {
        const session = sessions.get(tab.id);
        return session === undefined ? tab : { ...tab, session };
    });
    const withSessions = sessions.size === 0 ? withoutTransient : { ...withoutTransient, tabs };
    const center = withSessions.center;
    if (center === undefined || (isDurablePage(center.container) && !transient(center.container))) {
        return withSessions;
    }
    const { center: _transient, ...saved } = withSessions;
    return saved;
}

function parseCenter(value: unknown, tabs: readonly PaneTab[]): PaneTab | undefined {
    const saved = record(value);
    const id = idOf(saved?.id);
    const container = idOf(saved?.container);
    if (id === undefined || container === undefined || !isDurablePage(container)) return undefined;
    if (tabs.some((tab) => tab.id === id)) return undefined;
    return { id, container };
}

// Returns undefined when the value is not a layout this build can read. Fields that are
// wrong inside a readable layout fall back to their defaults one by one.
export function parseLayout(value: unknown): LayoutState | undefined {
    const source = record(value);
    if (source === undefined || source.version !== 1) return undefined;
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

    const { tabs, recentTabs, tabSeq, active } = parseTabs(source, locations.rightPane.active);
    const center = parseCenter(source.center, tabs);
    const { active: _saved, ...rightPane } = locations.rightPane;
    locations.rightPane = active === undefined ? rightPane : { ...rightPane, active };

    return {
        version: 1,
        locations,
        containerLocation,
        containerOrder,
        viewContainer,
        viewOrder,
        hiddenContainers: idList(source.hiddenContainers),
        ...(center === undefined ? {} : { center }),
        tabs,
        recentTabs,
        tabSeq: Math.max(tabSeq, highestTabNumber(center === undefined ? [] : [center])),
        hiddenViews: idList(source.hiddenViews),
        collapsedViews: idList(source.collapsedViews),
        arcGroupCollapsed: source.arcGroupCollapsed === true,
        generated,
    };
}
