import { artifactTitle, newestArtifacts } from "./artifact-store.ts";

const EXCERPT_CHARS = 240;

export interface ArtifactLibraryItem {
    readonly id: string;
    readonly title: string;
    readonly updatedAt: string;
    readonly query: { readonly session: string; readonly artifact: string };
    readonly excerpt: string;
}

export interface ArtifactLibraryPage {
    readonly items: readonly ArtifactLibraryItem[];
    readonly total: number;
}

export function libraryItems(root: string, limit: number): ArtifactLibraryPage {
    const page = newestArtifacts(root, limit);
    return {
        items: page.artifacts.map(({ ref, markdown, updatedAt }) => ({
            id: `${ref.sessionId}/${ref.name}`,
            title: artifactTitle(markdown, ref.name),
            updatedAt,
            query: { session: ref.sessionId, artifact: ref.name },
            excerpt: markdownExcerpt(markdown),
        })),
        total: page.total,
    };
}

export function markdownExcerpt(markdown: string): string {
    return bodyAfterTitle(markdown)
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[#*`>]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, EXCERPT_CHARS);
}

// Matches the title rule in artifactTitle: the first heading, else the first non-empty line.
function bodyAfterTitle(markdown: string): string {
    const lines = markdown.split("\n");
    let titleIndex = lines.findIndex((line) => /^#{1,6}\s+/.test(line));
    if (titleIndex < 0) {
        titleIndex = lines.findIndex((line) => line.trim().length > 0);
    }
    return lines.slice(titleIndex + 1).join("\n");
}
