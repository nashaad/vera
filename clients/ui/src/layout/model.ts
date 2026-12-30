import type { PaneRoute } from "../pages/pane-route.ts";
import { ARCHIVED_KEY } from "../protocol/sidebarTree.ts";

export const CONTENT_AREAS = ["center", "rightPane"] as const;
export type ContentAreaId = (typeof CONTENT_AREAS)[number];

export const LOCATIONS = ["sidebar", "rightPane", "panel"] as const;
export type LocationId = (typeof LOCATIONS)[number];

export const LOCATION_TITLES: Readonly<Record<LocationId, string>> = {
    sidebar: "Sidebar",
    rightPane: "Right Pane",
    panel: "Panel",
};

// Layout sizes are not theme: widths for the sidebar and right pane, height for the panel.
export const LOCATION_SIZES: Readonly<Record<LocationId, { initial: number; min: number; max: number }>> = {
    sidebar: { initial: 256, min: 160, max: 640 },
    rightPane: { initial: 440, min: 240, max: 900 },
    panel: { initial: 240, min: 80, max: 600 },
};

export const MAIN_MIN_WIDTH = 320;

export function isLocationId(value: unknown): value is LocationId {
    return typeof value === "string" && (LOCATIONS as readonly string[]).includes(value);
}

export function clampSize(location: LocationId, size: number): number {
    const { min, max } = LOCATION_SIZES[location];
    return Math.min(max, Math.max(min, Math.round(size)));
}

// A contribution names a default container (views) or a default location (containers),
// never a position. The shape is internal until extensions can register.
export interface ContainerContribution {
    readonly id: string;
    readonly title: string;
    readonly icon: string;
    readonly location: LocationId;
    // The most tabs of this kind across both content panes; no limit when absent.
    readonly maxTabs?: number;
    // Tabs of this kind are left out of the saved layout.
    readonly transientTabs?: boolean;
}

export interface ViewContribution {
    readonly id: string;
    readonly title: string;
    readonly container: string;
}

// How many tabs the center holds. `inProject` swaps `max` for `projectMax`; it comes from the window, not the saved layout.
export interface CenterTabsPolicy {
    readonly max: number;
    readonly projectMax: number;
    readonly inProject: boolean;
}

export interface RegistrySnapshot {
    readonly containers: readonly ContainerContribution[];
    readonly views: readonly ViewContribution[];
    // Absent means the center holds MAX_TABS tabs and refuses a non-chat open past that.
    readonly centerTabs?: CenterTabsPolicy;
}

export interface LocationState {
    readonly visible: boolean;
    readonly size: number;
    readonly active?: string;
}

// A container made by dragging a view out on its own; it has no registered default.
export interface GeneratedContainer {
    readonly title: string;
    readonly icon: string;
}

// Non-chat opens and moves stop when a content pane has this many tabs.
export const MAX_TABS = 16;

export interface SavedTabSession {
    readonly kind: "session" | "help" | "sidekick";
    // The session a sidekick was branched from.
    readonly primary?: string;
    readonly agentId: string;
    readonly title: string;
    readonly folder?: string;
    readonly chat: boolean;
}

export interface PaneItem {
    readonly type: string;
    readonly id: string;
}

// A content instance keeps its id when its placement changes.
export interface PaneTab {
    readonly id: string;
    readonly container: string;
    readonly restoreSession?: true;
    readonly session?: SavedTabSession;
    readonly route?: PaneRoute;
    readonly item?: PaneItem;
    readonly pagePath?: string;
}

export interface ContentPaneState {
    readonly tabs: readonly PaneTab[];
    readonly active?: string;
}

// The center tab the right pane is hidden for. It is set only while a pane that was visible is hidden.
export interface RoomState {
    readonly tab: string;
}

// A task tab in the right pane that a preview shows, and the pane as it was before the first preview.
// The tab keeps its id while the preview switches tasks. `kept` marks a tab that was open before the
// preview: it stays when the preview ends and is an ordinary tab otherwise.
export interface PreviewState {
    readonly tab: string;
    readonly kept?: true;
    readonly previousActive?: string;
    readonly previousVisible: boolean;
    readonly previousSize: number;
}

// What is open and closed in the sidebar's session list.
export interface SidebarFolds {
    // Absent until the first project list arrives and its newest project is opened.
    readonly expandedProjects?: readonly string[];
    readonly projectsCollapsed: boolean;
    readonly closedSections: readonly string[];
}

// The saved layout holds only what the person changed, plus explicit order lists.
// Ids that are no longer registered stay in it so a re-registered view returns.
export interface LayoutState {
    // Temporary hiding for the center tab in `room`; never saved.
    readonly room?: RoomState;
    // Temporary task tab in the right pane; never saved.
    readonly preview?: PreviewState;
    readonly version: 2;
    readonly locations: Readonly<Record<LocationId, LocationState>>;
    readonly containerLocation: Readonly<Record<string, LocationId>>;
    readonly pageAreas: Readonly<Record<string, ContentAreaId>>;
    readonly containerOrder: Readonly<Record<LocationId, readonly string[]>>;
    readonly viewContainer: Readonly<Record<string, string>>;
    readonly viewOrder: Readonly<Record<string, readonly string[]>>;
    readonly hiddenContainers: readonly string[];
    readonly panes: Readonly<Record<ContentAreaId, ContentPaneState>>;
    // Tab ids, the most recently active first.
    readonly recentTabs: readonly string[];
    // Counts the tab ids made so far, so an id is never used twice.
    readonly tabSeq: number;
    readonly hiddenViews: readonly string[];
    readonly collapsedViews: readonly string[];
    readonly arcGroupCollapsed: boolean;
    readonly sidebarFolds: SidebarFolds;
    readonly generated: Readonly<Record<string, GeneratedContainer>>;
}

export function defaultLayout(): LayoutState {
    return {
        version: 2,
        locations: {
            sidebar: { visible: true, size: LOCATION_SIZES.sidebar.initial },
            rightPane: { visible: false, size: LOCATION_SIZES.rightPane.initial },
            panel: { visible: false, size: LOCATION_SIZES.panel.initial },
        },
        containerLocation: {},
        pageAreas: {},
        containerOrder: { sidebar: [], rightPane: [], panel: [] },
        viewContainer: {},
        viewOrder: {},
        hiddenContainers: [],
        panes: { center: { tabs: [] }, rightPane: { tabs: [] } },
        recentTabs: [],
        tabSeq: 0,
        hiddenViews: [],
        collapsedViews: [],
        arcGroupCollapsed: false,
        sidebarFolds: { projectsCollapsed: false, closedSections: [ARCHIVED_KEY] },
        generated: {},
    };
}
