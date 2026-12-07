import { DISCOVER_PAGE_PATH } from "../../../../extensions/discover/placement.ts";
import { usePageLinks } from "./PageLinks.tsx";

export function useDiscover(): { readonly available: boolean; readonly open: () => void } {
    const links = usePageLinks();
    const page = links.annex?.pages.find((candidate) => candidate.path === DISCOVER_PAGE_PATH);
    return {
        available: page !== undefined,
        open: () => { if (page !== undefined) links.open({ page, path: page.path }); },
    };
}
