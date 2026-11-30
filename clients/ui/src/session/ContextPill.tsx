import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

import type { ContextCategorySummary, ContextPagePart } from "../../../../src/core-extensions/context/context-data.ts";

import { GaugeIcon } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { useMenuDismiss } from "../composer/useMenuDismiss.ts";
import { contextTrigger } from "../views/context-data.ts";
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

type SegmentTone = "prompt-a" | "prompt-b" | "tools" | "conversation" | "other" | "free";

interface ContextSegment {
    readonly label: string;
    readonly tokens: number;
    readonly tone: SegmentTone;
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
        const parts: ContextPagePart[] = [...(listing ? ["Messages" as const] : []), ...(prompts ? ["Instructions" as const, "System prompt" as const] : [])];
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
    const messages = context.components.filter((component) => component.kind === "message");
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
                    {segments.map((segment) => (
                        <span
                            key={segment.label}
                            className={`context-seg context-seg-${segment.tone}`}
                            style={{ width: `${segmentPercent(segment.tokens, capacity)}%` }}
                        />
                    ))}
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
                <ul className="context-messages">
                    {messages.length === 0 ? <li className="context-message-empty">No messages available.</li> : null}
                    {messages.map((message) => (
                        <li key={message.id} className="context-message">
                            <span className="context-message-name">{message.displayName}</span>
                            <span className="context-message-tokens">{tokenCount(message.estimatedTokens)}</span>
                        </li>
                    ))}
                </ul>
            ) : null}
            {report.summary?.projection_available === true ? <>
                <button type="button" className="context-toggle" aria-expanded={prompts} onClick={() => { if (prompts) { report.releasePage("Instructions"); report.releasePage("System prompt"); } setPrompts(!prompts); }}>{prompts ? "Hide prompt contributions" : "List prompt contributions"}</button>
                {prompts ? <>
                    <PopoverPage page={report.pages.Instructions} onPage={(cursor) => report.loadPage("Instructions", cursor)} />
                    <PopoverPage page={report.pages["System prompt"]} onPage={(cursor) => report.loadPage("System prompt", cursor)} />
                </> : null}
            </> : null}

            <button type="button" className="context-toggle" onClick={onOpenView}>Open context view</button>
            <CompactAction onCompact={onCompact} onStart={onStart} />
        </div>
    );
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

export function contextSummarySegments(context: ContextState, categories: readonly ContextCategorySummary[]): readonly ContextSegment[] {
    const segments: ContextSegment[] = categories.map((category, index) => ({
        label: category.label,
        tokens: category.tokens,
        tone: category.label === "Messages" ? "conversation" : category.label.includes("tools") ? "tools" : index % 2 === 0 ? "prompt-a" : "prompt-b",
    }));
    const counted = categories.reduce((sum, category) => sum + category.tokens, 0);
    if (context.tokens > counted) segments.push({ label: "Other", tokens: context.tokens - counted, tone: "other" });
    if (context.capacity !== undefined) segments.push({ label: "Free space", tokens: Math.max(0, context.capacity - context.tokens), tone: "free" });
    return segments;
}

// Prompt contributions are grouped by name; tool definitions and messages each get one segment.
// Components are estimates, so whatever the measured total holds beyond them is shown as Other.
export function contextSegments(context: ContextState): readonly ContextSegment[] {
    const prompts = new Map<string, number>();
    let tools = 0;
    let conversation = 0;
    let counted = 0;
    for (const component of context.components) {
        counted += component.estimatedTokens;
        if (component.kind === "tool_schema") tools += component.estimatedTokens;
        else if (component.kind === "message") conversation += component.estimatedTokens;
        else prompts.set(component.displayName, (prompts.get(component.displayName) ?? 0) + component.estimatedTokens);
    }
    const segments: ContextSegment[] = [];
    let index = 0;
    for (const [label, tokens] of prompts) {
        segments.push({ label, tokens, tone: index % 2 === 0 ? "prompt-a" : "prompt-b" });
        index += 1;
    }
    if (tools > 0) segments.push({ label: "Tool definitions", tokens: tools, tone: "tools" });
    if (conversation > 0) segments.push({ label: "Conversation", tokens: conversation, tone: "conversation" });
    if (context.tokens > counted) segments.push({ label: "Other", tokens: context.tokens - counted, tone: "other" });
    if (context.capacity !== undefined) {
        segments.push({ label: "Free space", tokens: Math.max(0, context.capacity - context.tokens), tone: "free" });
    }
    return segments;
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
