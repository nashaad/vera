import { useEffect, useRef } from "react";

import { XIcon } from "../../components/Icons.tsx";
import { useDiscover } from "../../pagepane/useDiscover.ts";
import { useDesktopFlags } from "../../state/useDesktopFlags.ts";
import type { ProbeOutcome } from "../controls.ts";
import type { CatalogRefreshNotice } from "../catalog-refresh.ts";
import type { ModelEntry } from "../settings.ts";
import { modelFacts, probeLine } from "./rows.ts";

export interface ModelDetailProps {
    readonly entry: ModelEntry | undefined;
    /** True while the details are open as a popover in a narrow section. */
    readonly open?: boolean;
    readonly onClose?: () => void;
    /** False while a layer above the panel owns Escape. */
    readonly escapeCloses?: boolean;
    readonly pinned: boolean;
    readonly enabled: boolean;
    readonly providerName: (provider: string) => string;
    readonly probing: boolean;
    readonly probeBusy: boolean;
    readonly probeResult: ProbeOutcome | undefined;
    readonly refreshNotice: CatalogRefreshNotice | undefined;
    readonly canRefresh: boolean;
    readonly refreshing: boolean;
    readonly onPick: (entry: ModelEntry) => void;
    readonly onPin: (entry: ModelEntry, on: boolean) => void;
    readonly onProbe: (entry: ModelEntry) => void;
    readonly onRefresh: (entry: ModelEntry) => void;
}

export function ModelDetail(props: ModelDetailProps) {
    const discover = useDiscover();
    const flags = useDesktopFlags();
    const { entry, open, onClose } = props;
    // Captured on the window so no other Escape handler also acts on this press.
    const panel = useRef<HTMLElement>(null);
    useEffect(() => {
        if (open !== true || onClose === undefined || props.escapeCloses === false) return undefined;
        const onKey = (event: KeyboardEvent): void => {
            if (event.key !== "Escape") return;
            // Only the narrow layout floats the panel; inline, Escape belongs to the sheet.
            const node = panel.current;
            if (node === null || node.ownerDocument.defaultView?.getComputedStyle(node).position !== "absolute") return;
            event.stopPropagation();
            event.preventDefault();
            onClose();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [open, onClose, props.escapeCloses]);
    if (entry === undefined) return <aside ref={panel} className="models-detail" data-open={props.open ? "true" : undefined}><div className="models-empty">Select a model</div></aside>;
    const pinLabel = props.pinned ? "Remove from favorites" : "Add to favorites";
    return (
        <aside ref={panel} className="models-detail" data-open={props.open ? "true" : undefined}>
            <div className="models-detail-head">
                <div className="models-detail-heading">
                    <div className="models-detail-name">{entry.shortLabel ?? entry.label}</div>
                    <div className="models-detail-provider">
                        {entry.maker === undefined ? "" : `${entry.maker} · `}
                        {props.providerName(entry.provider)}
                        {!entry.available ? <span className="models-detail-status"> · not offered now</span> : null}
                    </div>
                </div>
                <button type="button" className="models-detail-close" aria-label="Close details" title="Close details" onClick={props.onClose}>
                    <XIcon />
                </button>
            </div>
            {props.refreshNotice !== undefined && (
                <p className="models-refresh-status models-detail-refresh" role={props.refreshNotice.tone}>
                    {props.refreshNotice.text}
                </p>
            )}
            <div className="models-detail-info">
                {entry.description !== undefined && <p className="models-description">{entry.description}</p>}
                <div className="models-facts">
                    {modelFacts(entry, props.pinned).map((fact) => (
                        <div className="models-fact" key={fact.label}>
                            <span className="models-fact-key">{fact.label}</span>
                            <span className="models-fact-value" data-good={fact.good === true} data-mono={fact.mono === true}>
                                {fact.value}
                            </span>
                        </div>
                    ))}
                </div>
            </div>
            <div className="models-detail-foot">
                <div className="models-actions">
                    <button
                        type="button"
                        className="button button-primary models-button"
                        disabled={!props.enabled || !entry.available}
                        onClick={() => props.onPick(entry)}
                    >
                        Use in chat
                    </button>
                    <div className="models-actions-row">
                        <button
                            type="button"
                            className="button models-button"
                            disabled={!props.enabled}
                            onClick={() => props.onPin(entry, !props.pinned)}
                        >
                            {pinLabel}
                        </button>
                        <button
                            type="button"
                            className="button models-button"
                            disabled={!props.enabled || props.probeBusy}
                            onClick={() => props.onProbe(entry)}
                        >
                            {props.probing ? "Probing…" : "Probe it"}
                        </button>
                    </div>
                </div>
                {props.probeResult !== undefined && <div className="models-probe">{probeLine(props.probeResult)}</div>}
                <div className="models-note">Sends one short request to check that the model answers.</div>
                {flags.discover === "on" ? <p className="models-note models-discover-note">Scores and prices moved to Discover. <button type="button" className="models-text-link" disabled={!discover.available} onClick={discover.open}>Compare in Discover</button></p> : null}
                {props.canRefresh ? (
                    <button
                        type="button"
                        className="button models-button models-refresh-provider"
                        title={`Refresh ${props.providerName(entry.provider)} models`}
                        disabled={!props.enabled || props.refreshing}
                        onClick={() => props.onRefresh(entry)}
                    >
                        Refresh provider
                    </button>
                ) : null}
            </div>
        </aside>
    );
}
