export const NOTES_REQUESTS = [
    "image-lookup", "image-upload", "export-meta", "export-chunk", "export-close",
    "library", "discover", "list", "read", "read-page", "find", "head", "changes", "save", "create", "patch", "rename", "delete", "trash", "resolve-link",
    "backlinks", "suggest-titles", "broken-links", "block-id", "restore-block", "history", "revision", "restore",
    "conflicts", "resolve",
] as const;

export type NotesRequestName = (typeof NOTES_REQUESTS)[number];

const NAMES: ReadonlySet<string> = new Set(NOTES_REQUESTS);

export function isNotesRequestName(name: string): name is NotesRequestName {
    return NAMES.has(name);
}
