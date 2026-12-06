export const PROJECT_REQUESTS = [
    "list",
    "get",
    "create",
    "update",
    "add-session",
    "remove-session",
    "set-values",
    "for-session",
    "for-project",
] as const;

export type ProjectsRequestName = (typeof PROJECT_REQUESTS)[number];

const NAMES: ReadonlySet<string> = new Set(PROJECT_REQUESTS);

export function isProjectsRequestName(name: string): name is ProjectsRequestName {
    return NAMES.has(name);
}
