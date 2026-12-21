export type ServedPageId = "usage" | "runs";

export interface PageServerBuiltInPage {
    readonly id: ServedPageId;
    readonly label: string;
    readonly href: string;
    readonly about: string;
}

// The page server's own pages, ahead of the ones extensions add through /api/pages.
export const PAGE_SERVER_BUILT_IN_PAGES: readonly PageServerBuiltInPage[] = [
    {
        id: "usage",
        label: "Usage",
        href: "/usage",
        about: "Spend, tokens and conversations, read from the session files in your Vera home.",
    },
    {
        id: "runs",
        label: "Workflow runs",
        href: "/runs",
        about: "Workflows that have run in your Vera home, with their steps and cost.",
    },
];
