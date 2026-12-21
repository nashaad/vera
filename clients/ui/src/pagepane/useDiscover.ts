import { DISCOVER_PAGE_PATH } from "../../../../extensions/discover/placement.ts";
import { useDesktopFlags } from "../state/useDesktopFlags.ts";
import { usePageLinks } from "./PageLinks.tsx";

export function useDiscover(): { readonly available: boolean; readonly open: () => void } {
    const links = usePageLinks();
    const flags = useDesktopFlags();
    const page = flags.discover === "on" ? links.pageServer?.pages.find((candidate) => candidate.path === DISCOVER_PAGE_PATH) : undefined;
    return {
        available: page !== undefined,
        open: () => { if (page !== undefined) links.open({ page, path: page.path }); },
    };
}
