import { useCallback, useRef, useState, type CSSProperties } from "react";

import type { ContextCategorySummary } from "../../../../src/core-extensions/context/context-data.ts";

import { ChevronRightIcon, GaugeIcon } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { useMenuDismiss } from "../composer/useMenuDismiss.ts";
import { contextBreakdown, contextRows, contextTrigger, type ContextRow } from "../views/context-data.ts";
import type { ActiveSession } from "./activeSession.ts";
import type { ContextState } from "./model.ts";
import { tokenCount } from "./notices.ts";
import { watchOpening } from "./transcript.ts";
import { useContextReport } from "./useContextReport.ts";

export interface ContextPillProps {
    readonly session: ActiveSession;
}

// The context window as the title bar shows it: a percent when the capacity is known, tokens otherwise.
export function ContextPill({ session }: ContextPillProps) {
    const [open, setOpen] = useState(false);
    const { dispatch } = useWorkbench();
    const root = useRef<HTMLDivElement>(null);
    const close = useCallback(() => setOpen(false), []);
    useMenuDismiss(open, root, close);
    const placed = usePopoverPlacement(open, root);
    const context = session.watch.context;
    const opening = watchOpening(session.watch);
    const report = useContextReport(session, open);

    return (
        <div className="context-picker" ref={root}>
            <button
                type="button"
                className="pill-button context-pill"
                aria-haspopup="dialog"
                aria-expanded={open}
                title={context === undefined ? "No measurement yet" : "Context window usage"}
                data-empty={context === undefined}
                onClick={() => setOpen(!open)}
            >
                <GaugeIcon className="pill-icon" />
                <span className="pill-label" data-opening={opening}>
                    <span className="pill-label-value">{pillLabel(context, opening)}</span>
                    <span className="pill-label-reserve" aria-hidden="true">100%</span>
                </span>
            </button>
            {open ? <ContextPopover context={context} report={report} onOpenView={() => { close(); dispatch({ type: "activateContainer", container: CORE_CONTAINERS.context }); }} style={placed} /> : null}
        </div>
    );
}

export function pillLabel(context: ContextState | undefined, opening: boolean): string {
    if (context === undefined) return opening ? "" : "–";
    if (context.capacity === undefined) return tokenCount(context.tokens);
    return `${percentOf(context.tokens, context.capacity)}%`;
}

function percentOf(tokens: number, capacity: number): number {
    if (capacity <= 0) return 0;
    return Math.round((tokens / capacity) * 100);
}

interface ContextPopoverProps {
    readonly context: ContextState | undefined;
    readonly report: ReturnType<typeof useContextReport>;
    readonly onOpenView: () => void;
    readonly style: CSSProperties | undefined;
}

function OpenContextRow({ onOpen }: { readonly onOpen: () => void }) {
    return (
        <>
            <div className="menu-separator" />
            <button type="button" className="menu-item model-item context-open-view" onClick={onOpen}>
                <span className="model-item-name">Open context view</span>
                <ChevronRightIcon className="model-chevron" />
            </button>
        </>
    );
}

function ContextPopover({ context, report, onOpenView, style }: ContextPopoverProps) {
    if (context === undefined) {
        return (
            <div className="context-pop" role="dialog" data-popover="below-end" style={style} aria-label="Context usage">
                <p className="context-empty">No measurement yet.</p>
                <OpenContextRow onOpen={onOpenView} />
            </div>
        );
    }

    const segments = report.summary === undefined ? contextSegments(context) : contextSummarySegments(context, report.summary.categories);
    const capacity = context.capacity;
    let usedRemaining = context.tokens;
    const headline = context.capacity === undefined
        ? `${tokenCount(context.tokens)} tokens`
        : `${tokenCount(context.tokens)} of ${tokenCount(context.capacity)} tokens`;
    const basis = context.estimated ? "estimated" : "measured";
    const trigger = triggerPosition(context);

    return (
        <div className="context-pop" role="dialog" data-popover="below-end" style={style} aria-label="Context usage">
            <div className="context-head">
                <span className="context-headline">{headline}</span>
                <span className="context-basis">{basis}</span>
            </div>

            {capacity === undefined ? null : (
                <div className="context-bar" aria-hidden="true">
                    {segments.map((segment) => {
                        const available = segment.tone === "reserve" || segment.tone === "free" ? segment.tokens : Math.min(usedRemaining, segment.tokens);
                        if (segment.tone !== "reserve" && segment.tone !== "free") usedRemaining -= available;
                        return <span key={segment.label} className={`context-seg context-seg-${segment.tone}`} style={{ width: `${segmentPercent(available, capacity)}%` }} />;
                    })}
                    {trigger === undefined ? null : (
                        <span className="context-trigger" style={{ left: `${trigger}%` }} />
                    )}
                </div>
            )}

            {report.status === "unsupported" || report.status === "unavailable" ? <p className="context-trigger-note">Breakdown is partial, earlier items may be missing.</p> : null}
            {report.summary?.projection_available === false ? <p className="context-trigger-note">No category split in this snapshot.</p> : null}
            <ul className="context-legend">
                {segments.map((segment) => (
                    <li key={segment.label} className="context-legend-row">
                        <span className={`context-swatch context-seg-${segment.tone}`} />
                        <span className="context-legend-label">{segment.label}</span>
                        <span className="context-legend-tokens">{tokenCount(segment.tokens)}</span>
                    </li>
                ))}
            </ul>

            {contextTrigger(context) === undefined ? null : (
                <p className="context-trigger-note">Automatic compaction is checked at {tokenCount(contextTrigger(context)!)}</p>
            )}

            <OpenContextRow onOpen={onOpenView} />
        </div>
    );
}

export function contextSummarySegments(context: ContextState, categories: readonly ContextCategorySummary[]): readonly ContextRow[] {
    return contextRows(contextBreakdown(context, categories));
}

export function contextSegments(context: ContextState): readonly ContextRow[] {
    return contextRows(contextBreakdown(context));
}

function segmentPercent(tokens: number, capacity: number): number {
    if (capacity <= 0) return 0;
    return Math.min(100, (tokens / capacity) * 100);
}

function triggerPosition(context: ContextState): number | undefined {
    if (context.capacity === undefined || context.capacity <= 0) return undefined;
    const trigger = contextTrigger(context);
    return trigger === undefined ? undefined : Math.min(100, (trigger / context.capacity) * 100);
}
