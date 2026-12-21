import { PAGE_SERVER_BUILT_IN_PAGES, type ServedPageId } from "../../../../src/page-server/built-in-pages.ts";
import { DISCOVER_PAGE_PATH } from "../../../../extensions/discover/placement.ts";
import type { ServedPage } from "../protocol/bridge.ts";
import type { CommandRegistry } from "./registry.ts";

export const PAGE_COMMANDS = {
    usage: "page.usage",
    runs: "page.runs",
} as const satisfies Record<ServedPageId, string>;

export interface PageCommandTarget {
    readonly open: (page: ServedPage, path: string) => void;
}

// Discover is listed only while its flag is on; every other page is always a command.
export function pageCommandsPages(pages: readonly ServedPage[], discoverOn: boolean): readonly ServedPage[] {
    return pages.filter((page) => page.path !== DISCOVER_PAGE_PATH || discoverOn);
}

export function registerPageCommands(registry: CommandRegistry, target: PageCommandTarget, pages: readonly ServedPage[]): () => void {
    const available = PAGE_SERVER_BUILT_IN_PAGES.map((builtin) => pages.find((page) => page.path === builtin.href) ?? {
        label: builtin.label,
        path: builtin.href,
    });
    const listed = new Set(available.map((page) => page.path));
    for (const page of pages) {
        if (listed.has(page.path)) continue;
        listed.add(page.path);
        available.push(page);
    }
    const disposers = available.map((page) => {
        const builtin = PAGE_SERVER_BUILT_IN_PAGES.find((candidate) => candidate.href === page.path);
        const id = builtin === undefined ? `page.extension.${encodeURIComponent(page.path)}` : PAGE_COMMANDS[builtin.id];
        return registry.register({ id, title: page.label, run: () => target.open(page, page.path) });
    });
    return () => {
        for (const dispose of disposers) dispose();
    };
}
