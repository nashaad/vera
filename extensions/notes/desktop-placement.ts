export const NOTES_PAGE_PATH = "/x/vera.notes/notes";
export const NOTES_PLACEMENT_CHANNEL = "vera-notes-placement-v1";
export const NOTES_SELECTION_CHANNEL = "vera-notes-selection-v1";
export const MAX_NOTE_ID_LENGTH = 256;

export interface NotesPlacementMessage {
    readonly channel: typeof NOTES_PLACEMENT_CHANNEL;
    readonly frame: string;
    readonly center: boolean;
}

export const NOTES_SHOWN_CHANNEL = "vera-notes-shown-v1";

// The app posts this each time a hidden Notes page is on screen again.
export interface NotesShownMessage {
    readonly channel: typeof NOTES_SHOWN_CHANNEL;
    readonly frame: string;
}

export interface NotesSelectionRequest {
    readonly channel: typeof NOTES_SELECTION_CHANNEL;
    readonly frame: string;
    readonly kind: "restore" | "release";
}

export interface NotesSelectionValue {
    readonly channel: typeof NOTES_SELECTION_CHANNEL;
    readonly frame: string;
    readonly kind: "selection" | "restored";
    readonly id: string | null;
}

export function validNoteId(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= MAX_NOTE_ID_LENGTH;
}


export const NOTES_SESSION_CHANNEL = "vera-notes-session-v1";
export const MAX_NOTES_TABS = 20;
// A saved session may hold more tabs than the strip shows; the page keeps the first MAX_NOTES_TABS.
export const MAX_SESSION_TABS = 200;
export const MAX_OPEN_FOLDERS = 200;
export const MAX_SESSION_TITLE_LENGTH = 240;
export const MAX_NOTES_SESSION_CHARS = 32 * 1024;

export interface NotesSessionTab {
    readonly id: string | null;
    readonly title: string;
}

export interface NotesSessionState {
    readonly tabs: readonly NotesSessionTab[];
    readonly active: number;
    readonly folder: string;
    readonly expanded: readonly string[];
    readonly collapsed: readonly string[];
}

export interface NotesSessionRequest {
    readonly channel: typeof NOTES_SESSION_CHANNEL;
    readonly frame: string;
    readonly kind: "restore" | "release";
}

export interface NotesSessionValue {
    readonly channel: typeof NOTES_SESSION_CHANNEL;
    readonly frame: string;
    readonly kind: "state" | "restored";
    readonly state: NotesSessionState | null;
}

function folderIdList(value: unknown): readonly string[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_OPEN_FOLDERS) return undefined;
    const result: string[] = [];
    for (const item of value) {
        if (!validNoteId(item) || result.includes(item)) return undefined;
        result.push(item);
    }
    return result;
}

export function validNotesSession(value: unknown): NotesSessionState | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    const record = value as Record<string, unknown>;
    if (!Array.isArray(record.tabs) || record.tabs.length < 1 || record.tabs.length > MAX_SESSION_TABS) return undefined;
    const tabs: NotesSessionTab[] = [];
    for (const item of record.tabs) {
        if (typeof item !== "object" || item === null) return undefined;
        const tab = item as Record<string, unknown>;
        if (tab.id !== null && !validNoteId(tab.id)) return undefined;
        if (typeof tab.title !== "string" || tab.title.length > MAX_SESSION_TITLE_LENGTH) return undefined;
        tabs.push({ id: tab.id, title: tab.title });
    }
    if (!Number.isSafeInteger(record.active) || (record.active as number) < 0 || (record.active as number) >= tabs.length) return undefined;
    if (typeof record.folder !== "string" || (record.folder !== "" && !validNoteId(record.folder))) return undefined;
    const expanded = folderIdList(record.expanded);
    const collapsed = folderIdList(record.collapsed);
    if (!expanded || !collapsed) return undefined;
    const open = new Set(expanded);
    return {
        tabs,
        active: record.active as number,
        folder: record.folder,
        expanded,
        collapsed: collapsed.filter(id => !open.has(id)),
    };
}
