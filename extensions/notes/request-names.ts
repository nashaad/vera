export const NOTES_REQUESTS = [
    "image-upload-start", "image-upload-image", "image-upload-abort", "image-upload-finish",
    "image-upload-result", "image-lookup", "export-meta", "export-links", "export-chunk", "export-close",
    "library", "discover", "list", "read", "head", "changes", "save", "create", "rename", "delete", "resolve-link",
    "backlinks", "broken-links", "block-id", "restore-block", "history", "revision", "restore",
    "conflicts", "resolve",
] as const;

export type NotesRequestName = (typeof NOTES_REQUESTS)[number];

const NAMES: ReadonlySet<string> = new Set(NOTES_REQUESTS);

export function isNotesRequestName(name: string): name is NotesRequestName {
    return NAMES.has(name);
}
