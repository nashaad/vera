export const NOTES_PAGE_PATH = "/x/vera.notes/notes";
export const NOTES_PLACEMENT_CHANNEL = "vera-notes-placement-v1";
export const NOTES_SELECTION_CHANNEL = "vera-notes-selection-v1";
export const MAX_NOTE_ID_LENGTH = 256;

export interface NotesPlacementMessage {
    readonly channel: typeof NOTES_PLACEMENT_CHANNEL;
    readonly frame: string;
    readonly center: boolean;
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
