export type PageLayout = "full";

const LAYOUT_TIMEOUT_MS = 1_000;

interface ListedPage {
    readonly href: string;
    readonly layout?: PageLayout;
}

// Reads the page list this page server serves and returns the layout of the page at `path`.
export async function readPageLayout(path: string): Promise<PageLayout | undefined> {
    try {
        const response = await fetch("/api/pages", {
            cache: "no-store",
            signal: AbortSignal.timeout(LAYOUT_TIMEOUT_MS),
        });
        if (!response.ok) return undefined;
        const body: unknown = await response.json();
        return layoutOfPage(listedPages(body), path);
    } catch {
        return undefined;
    }
}

export function layoutOfPage(pages: readonly ListedPage[], path: string): PageLayout | undefined {
    return pages.find((page) => page.href === path)?.layout;
}

function listedPages(body: unknown): readonly ListedPage[] {
    if (typeof body !== "object" || body === null || !("pages" in body) || !Array.isArray(body.pages)) return [];
    return body.pages.filter(isListedPage).map(toListedPage);
}

function isListedPage(value: unknown): value is { readonly href: string } {
    return typeof value === "object" && value !== null && "href" in value && typeof value.href === "string";
}

function toListedPage(page: { readonly href: string }): ListedPage {
    const layout = "layout" in page && page.layout === "full" ? "full" : undefined;
    return { href: page.href, ...(layout === undefined ? {} : { layout }) };
}
