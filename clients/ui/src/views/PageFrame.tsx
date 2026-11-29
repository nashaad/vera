import { useState } from "react";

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
}

// One extension page in a frame with Reload and Open in your browser. The right pane and the main area both draw it.
export function PageFrame({ path, shown = path, allowUnlisted = false }: PageFrameProps) {
    const { annex, annexFailure } = usePageLinks();
    const [round, setRound] = useState(0);
    const page = annex === undefined ? undefined : pageAt(shown, annex.pages);
    const available = allowUnlisted || page?.path === path;
    return (
        <div className="browser">
            <div className="browser-bar">
                <button type="button" className="icon-button" aria-label="Reload" title="Reload" data-page-reload={annex !== undefined && available ? "" : undefined} onClick={() => setRound((current) => current + 1)}>
                    <RefreshIcon />
                </button>
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Open in your browser"
                    title="Open in your browser"
                    onClick={() => void (window.veraDesktop as DesktopBridge | undefined)?.openAnnexPage(shown)}
                >
                    <ExternalIcon />
                </button>
            </div>
            {annex === undefined && annexFailure === undefined ? <p className="view-empty">Finding Vera's pages…</p> : null}
            {annex === undefined && annexFailure !== undefined ? (
                <div className="browser-missing">
                    <h3>Vera's pages are not available</h3>
                    <p>{annexFailure}</p>
                </div>
            ) : null}
            {annex !== undefined && !available ? (
                <div className="browser-missing">
                    <h3>Not found</h3>
                    <p>The annex serves nothing at {path}.</p>
                </div>
            ) : null}
            {annex !== undefined && available ? <AnnexFrame annex={annex} entry={shown} title={page?.label ?? shown} round={round} /> : null}
        </div>
    );
}
