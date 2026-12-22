import type { ServedPage } from "../protocol/bridge.ts";

export function libraryPages(pages: readonly ServedPage[]): readonly ServedPage[] {
    return pages.filter((page) => page.place === "library" && page.extensionId !== undefined);
}
