export const FILE_TAB_LIMIT = 12;

export type FileTabMode = "source" | "preview";

// The disk revision and dirty flag live with the tab; the draft text itself is kept beside
// the tabs so a keystroke does not redraw the tree.
export interface FileDraft {
    readonly revision: string;
    readonly size: number;
    readonly lines: number;
    readonly dirty: boolean;
    readonly overBudget: boolean;
    readonly sourceVersion: number;
}

export interface FileTab {
    readonly path: string;
    readonly preview: boolean;
    readonly mode: FileTabMode;
    readonly lastUsed: number;
    readonly editing: boolean;
    readonly draft?: FileDraft;
}

export function fileTabDirty(tab: FileTab): boolean {
    return tab.draft?.dirty === true;
}

export interface FileTabsState {
    readonly tabs: readonly FileTab[];
    readonly activePath: string | null;
    readonly clock: number;
    // Set when an open request could not free a tab; the bar shows it until the next open.
    readonly notice?: string;
}

export const ALL_TABS_DIRTY_NOTICE = "Every open tab has unsaved changes. Save or close one to open another file.";

export interface OpenFileTabOptions {
    readonly preview?: boolean;
    readonly keep?: boolean;
    readonly line?: number;
}

export function isMarkdownFile(path: string): boolean {
    return /\.(?:md|markdown)$/i.test(path);
}

export interface FileTabLabel {
    readonly path: string;
    readonly label: string;
}

export type FileTreePosition = "left" | "right";
export type FileTabSize = 2 | 4 | 8;

export interface FileMenuSettings {
    readonly previewTabs: boolean;
    readonly wordWrap: boolean;
    readonly treePosition: FileTreePosition;
    readonly scrollPastEnd: boolean;
    readonly tabSize: FileTabSize;
}

export const DEFAULT_FILE_MENU_SETTINGS: FileMenuSettings = {
    previewTabs: true,
    wordWrap: true,
    treePosition: "right",
    scrollPastEnd: false,
    tabSize: 4,
};

export function emptyFileTabs(): FileTabsState {
    return { tabs: [], activePath: null, clock: 0 };
}

export function openFileTab(
    state: FileTabsState,
    path: string,
    options: OpenFileTabOptions = {},
): FileTabsState {
    const preview = options.keep === true ? false : options.preview === true;
    const clock = state.clock + 1;
    const existing = state.tabs.find((tab) => tab.path === path);
    let tabs = state.tabs.filter((tab) => !(preview && !existing && tab.preview && !fileTabDirty(tab)));

    if (existing) {
        const targetLine = isMarkdownFile(path) && Number.isSafeInteger(options.line) && (options.line ?? 0) >= 1;
        tabs = tabs.map((tab) => tab.path === path
            ? { ...tab, preview: tab.preview && preview, mode: targetLine ? "source" : tab.mode, lastUsed: clock }
            : tab);
    } else if (tabs.length >= FILE_TAB_LIMIT) {
        // The limit stays hard: the current tab stays selected and nothing is evicted unsaved.
        const evictable = tabs.filter((tab) => !fileTabDirty(tab));
        const candidates = evictable.filter((tab) => !tab.preview);
        const victim = [...candidates].sort((left, right) => left.lastUsed - right.lastUsed)[0]
            ?? [...evictable].sort((left, right) => left.lastUsed - right.lastUsed)[0];
        if (victim === undefined) return { ...state, notice: ALL_TABS_DIRTY_NOTICE };
        tabs = tabs.filter((tab) => tab.path !== victim.path);
    }

    if (!existing) tabs = [...tabs, { path, preview, mode: "source", lastUsed: clock, editing: false }];
    return { tabs, activePath: path, clock, notice: undefined };
}

export function activateFileTab(state: FileTabsState, path: string): FileTabsState {
    if (!state.tabs.some((tab) => tab.path === path)) return state;
    const clock = state.clock + 1;
    return {
        ...state,
        tabs: state.tabs.map((tab) => tab.path === path ? { ...tab, lastUsed: clock } : tab),
        activePath: path,
        clock,
        notice: undefined,
    };
}

export function setFileTabMode(state: FileTabsState, path: string, mode: FileTabMode): FileTabsState {
    const tab = state.tabs.find((entry) => entry.path === path);
    if (!tab || tab.mode === mode) return state;
    return { ...state, tabs: state.tabs.map((entry) => entry.path === path ? { ...entry, mode } : entry), notice: undefined };
}

export function closeFileTab(state: FileTabsState, path: string): FileTabsState {
    const tabs = state.tabs.filter((tab) => tab.path !== path);
    if (tabs.length === state.tabs.length) return state;
    const activePath = state.activePath === path
        ? [...tabs].sort((left, right) => right.lastUsed - left.lastUsed)[0]?.path ?? null
        : state.activePath;
    return { ...state, tabs, activePath, notice: undefined };
}

export function closeAllFileTabs(state: FileTabsState): FileTabsState {
    return { ...state, tabs: [], activePath: null, notice: undefined };
}

// Editing pins a preview tab and leaves the draft on the tab when the editor closes.
export function beginFileEdit(state: FileTabsState, path: string, draft: FileDraft): FileTabsState {
    const clock = state.clock + 1;
    return {
        ...state,
        tabs: state.tabs.map((tab) => tab.path === path
            ? { ...tab, editing: true, preview: false, mode: "source", draft, lastUsed: clock }
            : tab),
        clock,
    };
}

export function markFileDraftDirty(state: FileTabsState, path: string, dirty: boolean, lines: number): FileTabsState {
    return {
        ...state,
        tabs: state.tabs.map((tab) => tab.path === path && tab.draft !== undefined
            ? { ...tab, draft: { ...tab.draft, dirty, lines } }
            : tab),
    };
}

export function completeFileSave(state: FileTabsState, path: string, revision: string, size: number, lines: number, dirty: boolean, overBudget: boolean): FileTabsState {
    return {
        ...state,
        tabs: state.tabs.map((tab) => tab.path === path && tab.draft !== undefined
            ? { ...tab, draft: { ...tab.draft, revision, size, lines, dirty, overBudget } }
            : tab),
    };
}

export function discardFileDraft(state: FileTabsState, path: string): FileTabsState {
    return {
        ...state,
        tabs: state.tabs.map((tab) => tab.path === path
            ? { ...tab, editing: false, draft: undefined }
            : tab),
    };
}

export function stopFileEdit(state: FileTabsState, path: string): FileTabsState {
    return {
        ...state,
        tabs: state.tabs.map((tab) => tab.path === path ? { ...tab, editing: false } : tab),
    };
}

export function dirtyFileTabs(state: FileTabsState): readonly FileTab[] {
    return state.tabs.filter(fileTabDirty);
}

export function fileTabLabels(paths: readonly string[]): readonly FileTabLabel[] {
    const parts = paths.map((path) => path.replaceAll("\\", "/").split("/").filter(Boolean));
    return paths.map((path, index) => {
        const segments = parts[index] ?? [];
        const depth = Math.max(1, segments.length);
        let label = segments.slice(-1).join("/") || path;
        const basenameCollides = paths.some((other, otherIndex) => otherIndex !== index
            && parts[otherIndex]?.at(-1) === segments.at(-1));
        if (basenameCollides) {
            for (let suffix = 2; suffix <= depth; suffix += 1) {
                if (paths.every((other, otherIndex) => otherIndex === index
                    || parts[otherIndex]?.slice(-suffix).join("/") !== segments.slice(-suffix).join("/"))) {
                    label = segments.slice(-suffix).join("/");
                    break;
                }
                if (suffix === depth) label = segments.join("/") || path;
            }
        }
        return { path, label };
    });
}

export function updateFileMenuSettings(
    settings: FileMenuSettings,
    patch: Partial<FileMenuSettings>,
): FileMenuSettings {
    return { ...settings, ...patch };
}
