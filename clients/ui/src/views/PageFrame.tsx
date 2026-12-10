import { useLayoutEffect, useRef, useState } from "react";

import { pageAt } from "../browser/address.ts";
import { ExternalIcon, RefreshIcon } from "../components/Icons.tsx";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { AnnexFrame } from "./AnnexFrame.tsx";

interface PageFrameProps {
    // The annex path of the page this frame is held to.
    readonly path: string;
    // What the frame shows: the page's path with any query. Defaults to the page bare.
    readonly shown?: string;
    readonly allowUnlisted?: boolean;
    readonly visible?: boolean;
    readonly center?: boolean;
    readonly restart?: number;
}

// One extension page in a frame with Reload and Open in your browser. The right pane and the main area both draw it.
export function PageFrame({ path, shown = path, allowUnlisted = false, visible = false, center = false, restart = 0 }: PageFrameProps) {
    const { annex: liveAnnex, retainedAnnex, annexFailure, suspended, generation } = usePageLinks();
    const annex = liveAnnex ?? retainedAnnex;
    const [round, setRound] = useState(0);
    const reloadCount = round + restart;
    const page = annex === undefined ? undefined : pageAt(shown, annex.pages);
    const available = allowUnlisted || page?.path === path;
    const mounted = useRef<string | undefined>(undefined);
    const identity = annex !== undefined && page?.path === path && page.extensionId !== undefined
        ? JSON.stringify([annex.url, page.extensionId, page.pageId, path, shown, reloadCount, generation])
        : undefined;
    const keeping = suspended && identity !== undefined && mounted.current === identity;
    useLayoutEffect(() => {
        if (!suspended) mounted.current = available ? identity : undefined;
        else if (!keeping) mounted.current = undefined;
    }, [suspended, available, identity, keeping]);
    return (
        <div className="browser">
            <div className="browser-bar">
                <button type="button" className="icon-button" aria-label="Reload" title="Reload" disabled={suspended} data-page-reload={annex !== undefined && available && !suspended ? "" : undefined} onClick={() => setRound((current) => current + 1)}>
                    <RefreshIcon />
                </button>
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Open in your browser"
                    title="Open in your browser"
                    disabled={suspended}
                    onClick={() => void (window.veraDesktop as DesktopBridge | undefined)?.openAnnexPage(shown)}
                >
                    <ExternalIcon />
                </button>
            </div>
            {(annex === undefined && annexFailure === undefined) || suspended ? <p className="view-empty">Finding Vera's pages…</p> : null}
            {annex === undefined && annexFailure !== undefined ? (
                <div className="browser-missing">
                    <h3>Vera's pages are not available</h3>
                    <p>{annexFailure}</p>
                </div>
            ) : null}
            {annex !== undefined && !suspended && !available ? (
                <div className="browser-missing">
                    <h3>Not found</h3>
                    <p>The annex serves nothing at {path}.</p>
                </div>
            ) : null}
            {annex !== undefined && (suspended ? keeping : available) ? (
                <AnnexFrame key={`${generation}:${page?.extensionId ?? ""}:${page?.pageId ?? ""}`} annex={annex} entry={shown} title={page?.label ?? shown} round={reloadCount}
                    path={path} visible={visible && !suspended} suspended={suspended} center={center}
                    eligible={page?.path === path || path === "/usage" || path === "/runs"} />
            ) : null}
        </div>
    );
}
