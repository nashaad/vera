import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from "react";

import type { ServedPagesAnswer } from "../protocol/bridge.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { splitAddresses, pageServerLink, type PageServerLink } from "./links.ts";
import type { ContentAreaId } from "../layout/model.ts";
import { openPageServerPath } from "./open.ts";

interface PageLinks {
    // The pages the host's page server serves; undefined until the window has read them.
    readonly pageServer: ServedPagesAnswer | undefined;
    readonly retainedPageServer: ServedPagesAnswer | undefined;
    readonly suspended: boolean;
    readonly generation: number;
    readonly pageServerFailure: string | undefined;
    // `preferredArea` stands in for the page's own choice; a place the person gave the page still wins.
    readonly open: (link: PageServerLink, preferredArea?: ContentAreaId) => string | undefined;
    // Reuses the page's tab and remounts it at the link's exact address.
    readonly openExact: (link: PageServerLink) => string | undefined;
}

const PageLinksContext = createContext<PageLinks>({ pageServer: undefined, retainedPageServer: undefined, pageServerFailure: undefined, suspended: false, generation: 0, open: () => undefined, openExact: () => undefined });

export function usePageLinks(): PageLinks {
    return useContext(PageLinksContext);
}

// Lets text anywhere in the window open a page of the host's page server inside the window.
export function PageLinksProvider({ pageServer, pageServerFailure, suspended = false, generation = 0, children }: { readonly pageServer: ServedPagesAnswer | undefined; readonly pageServerFailure?: string | undefined; readonly suspended?: boolean; readonly generation?: number; readonly children: ReactNode }) {
    const workbench = useWorkbench();
    const latest = useRef(workbench);
    latest.current = workbench;
    const open = useCallback((link: PageServerLink, preferredArea?: ContentAreaId) =>
        openPageServerPath(latest.current, link.page, link.path, preferredArea), []);
    const openExact = useCallback((link: PageServerLink) => openPageServerPath(latest.current, link.page, link.path, undefined, undefined, true), []);
    const value = useMemo(() => ({ pageServer: suspended ? undefined : pageServer, retainedPageServer: suspended ? pageServer : undefined, pageServerFailure, suspended, generation, open, openExact }), [pageServer, pageServerFailure, suspended, generation, open, openExact]);
    return <PageLinksContext.Provider value={value}>{children}</PageLinksContext.Provider>;
}

interface PageLinkProps {
    readonly href: string;
    readonly children: ReactNode;
    // Text that was not written as a link stays plain when it names no page.
    readonly bare?: boolean;
}

// A link that opens a page of the host's page server in the window when `href` names one, and is otherwise inert.
export function PageLink({ href, children, bare = false }: PageLinkProps) {
    const { pageServer, open } = usePageLinks();
    const link = pageServerLink(href, pageServer);
    if (link === undefined) {
        return bare ? <>{children}</> : <a href={href} title={href} onClick={(event) => event.preventDefault()}>{children}</a>;
    }
    return (
        <a
            href={href}
            title={href}
            data-page-link={link.page.path}
            onClick={(event) => {
                event.preventDefault();
                open(link);
            }}
        >
            {children}
        </a>
    );
}

// Text with each loopback address in it drawn as a PageLink.
export function LinkedText({ text }: { readonly text: string }) {
    return (
        <>
            {splitAddresses(text).map((part, index) => (part.kind === "text"
                ? part.text
                : <PageLink key={index} href={part.url} bare>{part.url}</PageLink>))}
        </>
    );
}
