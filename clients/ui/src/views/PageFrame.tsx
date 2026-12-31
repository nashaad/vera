import { useLayoutEffect, useRef, useState } from "react";

import { pageAt } from "../browser/address.ts";
import { ExternalIcon, RefreshIcon } from "../components/Icons.tsx";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { PageServerFrame } from "./PageServerFrame.tsx";

interface PageFrameProps {
    // The page server path of the page this frame is held to.
    readonly path: string;
    // What the frame shows: the page's path with any query. Defaults to the page bare.
    readonly shown?: string;
    readonly allowUnlisted?: boolean;
    readonly visible?: boolean;
    readonly center?: boolean;
    readonly restart?: number;
    // A full page shows no bar. Its Reload button stays in the document for the Reload Page command.
    readonly fullPage?: boolean;
}

// One extension page in a frame with Reload and Open in your browser. The right pane and the main area both draw it.
export function PageFrame({ path, shown = path, allowUnlisted = false, visible = false, center = false, restart = 0, fullPage = false }: PageFrameProps) {
    const { pageServer: livePageServer, retainedPageServer, pageServerFailure, suspended, generation } = usePageLinks();
    const pageServer = livePageServer ?? retainedPageServer;
    const [round, setRound] = useState(0);
    const reloadCount = round + restart;
    const page = pageServer === undefined ? undefined : pageAt(shown, pageServer.pages);
    const available = allowUnlisted || page?.path === path;
    const mounted = useRef<string | undefined>(undefined);
    const identity = pageServer !== undefined && page?.path === path && page.extensionId !== undefined
        ? JSON.stringify([pageServer.url, page.extensionId, page.pageId, path, shown, reloadCount, generation])
        : undefined;
    const keeping = suspended && identity !== undefined && mounted.current === identity;
    useLayoutEffect(() => {
        if (!suspended) mounted.current = available ? identity : undefined;
        else if (!keeping) mounted.current = undefined;
    }, [suspended, available, identity, keeping]);
    return (
        <div className="browser">
            <div className="browser-bar" data-full-page={fullPage ? "" : undefined} aria-hidden={fullPage ? true : undefined}>
                <button type="button" className="icon-button" tabIndex={fullPage ? -1 : undefined} aria-label="Reload" title="Reload" disabled={suspended} data-page-reload={pageServer !== undefined && available && !suspended ? "" : undefined} onClick={() => setRound((current) => current + 1)}>
                    <RefreshIcon />
                </button>
                <button
                    type="button"
                    className="icon-button"
                    tabIndex={fullPage ? -1 : undefined}
                    aria-label="Open in your browser"
                    title="Open in your browser"
                    disabled={suspended}
                    onClick={() => void (window.veraDesktop as DesktopBridge | undefined)?.openServedPage(shown)}
                >
                    <ExternalIcon />
                </button>
            </div>
            {(pageServer === undefined && pageServerFailure === undefined) || suspended ? <p className="view-empty">Opening…</p> : null}
            {pageServer === undefined && pageServerFailure !== undefined ? (
                <div className="browser-missing">
                    <h3>This page can't open</h3>
                    <p>{pageServerFailure}</p>
                </div>
            ) : null}
            {pageServer !== undefined && !suspended && !available ? (
                <div className="browser-missing">
                    <h3>Not found</h3>
                    <p>There is no page at {path}.</p>
                </div>
            ) : null}
            {pageServer !== undefined && (suspended ? keeping : available) ? (
                <PageServerFrame key={`${generation}:${page?.extensionId ?? ""}:${page?.pageId ?? ""}`} pageServer={pageServer} entry={shown} title={page?.label ?? shown} round={reloadCount}
                    path={path} visible={visible && !suspended} suspended={suspended} center={center}
                    eligible={page?.path === path || path === "/usage" || path === "/runs"} />
            ) : null}
        </div>
    );
}
