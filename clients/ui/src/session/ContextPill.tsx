import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

import type { ContextCategorySummary, ContextPagePart } from "../../../../src/core-extensions/context/context-data.ts";

import { GaugeIcon } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { useMenuDismiss } from "../composer/useMenuDismiss.ts";
import { contextBreakdown, contextRows, contextTrigger, type ContextRow } from "../views/context-data.ts";
import type { ActiveSession } from "./activeSession.ts";
import { canStart } from "./liveSession.ts";
import type { ContextState } from "./model.ts";
import { tokenCount } from "./notices.ts";
import { StartSessionButton } from "./StartSession.tsx";
import { watchOpening } from "./transcript.ts";
import { useContextReport, type ContextReportPageState } from "./useContextReport.ts";

export interface ContextPillProps {
    readonly session: ActiveSession;
    readonly onCompact: () => void;
}

// The context window as the title bar shows it: a percent when the capacity is known, tokens otherwise.
export function ContextPill({ session, onCompact }: ContextPillProps) {
    const [open, setOpen] = useState(false);
    const { dispatch } = useWorkbench();
    const root = useRef<HTMLDivElement>(null);
    const close = useCallback(() => setOpen(false), []);
    useMenuDismiss(open, root, close);
    const placed = usePopoverPlacement(open, root);
    const context = session.watch.context;
    const opening = watchOpening(session.watch);
    const stopped = canStart(session.watch);
    const report = useContextReport(session, open);

    const compact = () => {
        close();
        onCompact();
    };
    const start = () => {
        close();
        session.start();
    };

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
            {open ? <ContextPopover context={context} report={report} onCompact={compact} onStart={stopped ? start : undefined} onOpenView={() => { close(); dispatch({ type: "activateContainer", container: CORE_CONTAINERS.context }); }} style={placed} /> : null}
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
    readonly onCompact: () => void;
    readonly onOpenView: () => void;
    // Set while the session is stopped: compacting needs it running.
    readonly onStart: (() => void) | undefined;
    readonly style: CSSProperties | undefined;
}

function CompactAction({ onCompact, onStart }: Pick<ContextPopoverProps, "onCompact" | "onStart">) {
    if (onStart === undefined) return <button type="button" className="context-compact" onClick={onCompact}>Compact</button>;
    return (
        <>
            <p className="context-empty">This session is not running.</p>
            <StartSessionButton onStart={onStart} />
        </>
    );
}

function ContextPopover({ context, report, onCompact, onStart, onOpenView, style }: ContextPopoverProps) {
    const [listing, setListing] = useState(false);
    const [prompts, setPrompts] = useState(false);
    useEffect(() => {
        if (report.summary?.projection_available !== true) return;
        const parts: ContextPagePart[] = [...(listing ? ["Messages" as const] : []), ...(prompts ? ["Instructions" as const, "Skills" as const, "System prompt" as const] : [])];
        for (const part of parts) if (report.pages[part] === undefined) report.loadPage(part);
    }, [listing, prompts, report.summary, report.pages, report.loadPage]);
    if (context === undefined) {
        return (
            <div className="context-pop" role="dialog" data-popover="below-end" style={style} aria-label="Context usage">
                <p className="context-empty">No measurement yet.</p>
                <button type="button" className="context-toggle" onClick={onOpenView}>Open context view</button>
                <CompactAction onCompact={onCompact} onStart={onStart} />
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

            <button
                type="button"
                className="context-toggle"
                aria-expanded={listing}
                onClick={() => { if (listing) report.releasePage("Messages"); setListing(!listing); }}
            >
                {listing ? "Hide messages" : "List every message"}
            </button>
            {listing ? report.summary?.projection_available === true ? <PopoverPage page={report.pages.Messages} onPage={(cursor) => report.loadPage("Messages", cursor)} /> : (
                <FallbackPage components={context.components} kind="message" empty="No messages available." />
            ) : null}
            <button type="button" className="context-toggle" aria-expanded={prompts} onClick={() => { if (prompts) { report.releasePage("Instructions"); report.releasePage("Skills"); report.releasePage("System prompt"); } setPrompts(!prompts); }}>{prompts ? "Hide prompt contributions" : "List prompt contributions"}</button>
            {prompts ? report.summary?.projection_available === true ? <>
                <PopoverPage page={report.pages.Instructions} onPage={(cursor) => report.loadPage("Instructions", cursor)} />
                <PopoverPage page={report.pages.Skills} onPage={(cursor) => report.loadPage("Skills", cursor)} />
                <PopoverPage page={report.pages["System prompt"]} onPage={(cursor) => report.loadPage("System prompt", cursor)} />
            </> : <FallbackPage components={context.components} kind="prompt_contribution" empty="No prompt contributions available." /> : null}

            <button type="button" className="context-toggle" onClick={onOpenView}>Open context view</button>
            <CompactAction onCompact={onCompact} onStart={onStart} />
        </div>
    );
}

const FALLBACK_PAGE_SIZE = 40;

interface FallbackPageProps {
    readonly components: ContextState["components"];
    readonly kind: "message" | "prompt_contribution";
    readonly empty: string;
}

function FallbackPage({ components, kind, empty }: FallbackPageProps) {
    const [index, setIndex] = useState(0);
    let count = 0;
    for (const component of components) {
        if (component.kind === kind) count += 1;
    }
    const pages = Math.ceil(count / FALLBACK_PAGE_SIZE);
    const current = Math.min(index, Math.max(0, pages - 1));
    const first = current * FALLBACK_PAGE_SIZE;
    const shown: ContextState["components"][number][] = [];
    let matchingIndex = 0;
    for (const component of components) {
        if (component.kind !== kind) continue;
        if (matchingIndex >= first && shown.length < FALLBACK_PAGE_SIZE) shown.push(component);
        matchingIndex += 1;
    }
    return <>
        <ul className="context-messages">
            {count === 0 ? <li className="context-message-empty">{empty}</li> : null}
            {shown.map((item, offset) => <li className="context-message" key={`${item.id}-${offset}`}><span className="context-message-name">{item.displayName}</span><span className="context-message-tokens">{tokenCount(item.estimatedTokens)}</span></li>)}
        </ul>
        {pages > 1 ? <div className="context-page">
            <button type="button" className="context-toggle" disabled={current === 0} onClick={() => setIndex(0)}>First page</button>
            <span>Page {current + 1} of {pages}</span>
            <button type="button" className="context-toggle" disabled={current + 1 >= pages} onClick={() => setIndex(current + 1)}>Next page</button>
        </div> : null}
    </>;
}

function PopoverPage({ page, onPage }: { readonly page: ContextReportPageState | undefined; readonly onPage: (cursor?: { readonly component: number; readonly part: number }) => void }) {
    if (page === undefined || page.status === "loading") return <p className="context-trigger-note">Loading details.</p>;
    if (page.status === "unavailable" || page.page === undefined) return <p className="context-trigger-note">Details are unavailable.</p>;
    return <>
        <ul className="context-messages">
            {page.page.items.length === 0 ? <li className="context-message-empty">No items.</li> : null}
            {page.page.items.map((item, index) => <li className="context-message" key={`${item.id ?? item.name}-${index}`}><span className="context-message-name">{item.name}{item.truncated ? " (truncated)" : ""}</span><span className="context-message-tokens">{tokenCount(item.estimatedTokens)}</span></li>)}
        </ul>
        {page.page.next === undefined ? null : <button type="button" className="context-toggle" onClick={() => onPage(page.page?.next)}>Next page</button>}
        {page.first ? null : <button type="button" className="context-toggle" onClick={() => onPage()}>First page</button>}
    </>;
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
