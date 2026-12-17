export const PROJECT_REQUESTS = [
    "list",
    "get",
    "create",
    "update",
    "delete",
    "add-folder",
    "remove-folder",
    "add-session",
    "remove-session",
    "set-values",
    "report-thread",
    "mark-thread-read",
    "set-thread-resolved",
    "get-description",
    "set-description",
    "for-session",
    "for-project",
    "list-roots",
    "list-files",
    "owned-sessions",
] as const;

export type ProjectsRequestName = (typeof PROJECT_REQUESTS)[number];

const NAMES: ReadonlySet<string> = new Set(PROJECT_REQUESTS);

export function isProjectsRequestName(name: string): name is ProjectsRequestName {
    return NAMES.has(name);
}
