import { useEffect, useState } from "react";

import type { ContextPagePart } from "../../../../src/core-extensions/context/context-data.ts";

import { BranchIcon, FolderIcon, LaptopIcon } from "../components/Icons.tsx";
import { useBranch } from "../composer/useBranch.ts";
import { deviceLabel } from "../pages/devices.ts";
import { folderName } from "../protocol/sessionGroups.ts";
import { useActiveSession, type ActiveSession } from "../session/activeSession.ts";
import { requestCompaction } from "../session/compact.ts";
import { canStart } from "../session/liveSession.ts";
import { tokenCount } from "../session/notices.ts";
import { StartSessionButton } from "../session/StartSession.tsx";
import { useContextReport, type ContextReportPageState } from "../session/useContextReport.ts";
import { uiPlatform } from "../session/windows-paths.ts";
import { contextBreakdown, type ContextCategory } from "./context-data.ts";
import type { ViewProps } from "./env.tsx";

const DETAIL_LIMIT = 30;
const TONES = ["category-a", "category-b", "category-c", "category-d"] as const;

export function ContextView(_props: ViewProps) {
    const session = useActiveSession();
    if (session === undefined) return <p className="view-empty">Open a session to see its context.</p>;
    return <ContextBody key={session.agentId} session={session} />;
}

function ContextBody({ session }: { readonly session: ActiveSession }) {
    const [expanded, setExpanded] = useState<ReadonlySet<ContextPagePart>>(new Set());
    const [contextExpanded, setContextExpanded] = useState(true);
    const branch = useBranch(session.bridge, session.chat ? undefined : session.folder);
    const context = session.watch.context;
    const report = useContextReport(session, true);
    useEffect(() => {
        if (report.summary?.projection_available !== true) return;
        for (const part of expanded) {
            if (report.pages[part] === undefined) report.loadPage(part);
        }
    }, [expanded, report.summary, report.pages, report.loadPage]);
    const toggle = (label: ContextPagePart): void => {
        if (expanded.has(label)) report.releasePage(label);
        setExpanded((current) => {
            const next = new Set(current);
            if (next.has(label)) next.delete(label); else next.add(label);
            return next;
        });
    };
    const breakdown = context === undefined ? undefined : contextBreakdown(context, report.summary?.categories);
    const capacity = context?.capacity;
    const percent = (tokens: number): string | undefined => capacity === undefined || capacity <= 0 ? undefined : `${(tokens / capacity * 100).toFixed(1)}%`;
    const width = (tokens: number): number => capacity === undefined || capacity <= 0 ? 0 : Math.max(0, Math.min(100, tokens / capacity * 100));
    const largeCategories = [...(breakdown?.categories ?? [])]
        .filter((category) => category.tokens > 0 && category.tokens >= (capacity ?? context?.tokens ?? 0) * 0.01)
        .sort((a, b) => b.tokens - a.tokens)
        .slice(0, TONES.length);
    const toneOf = (label: string): string => {
        const index = largeCategories.findIndex((category) => category.label === label);
        return index < 0 ? "other" : TONES[index]!;
    };
    let usedRemaining = context?.tokens ?? 0;
    const usedBar = (tokens: number): number => {
        const amount = Math.min(usedRemaining, tokens);
        usedRemaining -= amount;
        return width(amount);
    };
    return (
        <div className="context-view">
            <section className="context-view-section">
                <h3>Environment</h3>
                <div className="context-environment-row"><LaptopIcon />{deviceLabel(uiPlatform())}</div>
                {session.chat || session.folder !== undefined ? <div className="context-environment-row"><FolderIcon /><span title={session.chat ? undefined : session.folder}>{session.chat ? "Chat" : folderName(session.folder!)}</span></div> : null}
                {branch === undefined ? null : <div className="context-environment-row"><BranchIcon /><span title={branch}>{branch}</span></div>}
            </section>
            <section className="context-view-section">
                <h3><button type="button" className="context-section-toggle" aria-expanded={contextExpanded} onClick={() => {
                    if (contextExpanded) {
                        for (const part of expanded) report.releasePage(part);
                        setExpanded(new Set());
                    }
                    setContextExpanded(!contextExpanded);
                }}>{contextExpanded ? "▾" : "▸"} Context</button></h3>
                {contextExpanded ? <>{context === undefined || breakdown === undefined ? <p className="context-empty">No measurement yet.</p> : <>
                    <div className="context-view-summary" title="Percentages are of the whole context window"><span>{capacity === undefined ? tokenCount(context.tokens) + " tokens" : `${percent(context.tokens)} used`}</span><span>{capacity === undefined ? "" : `${tokenCount(context.tokens)} / ${tokenCount(capacity)}`}</span></div>
                    <p className="context-view-note">Total {context.estimated ? "estimated" : "measured"}{report.summary?.projection_available === false ? ". No category split in this snapshot." : `; category estimates${breakdown.partial ? " (partial)" : ""}.`}</p>
                    {capacity === undefined ? null : <div className="context-bar context-view-bar" aria-hidden="true">
                        {breakdown.categories.map((category) => <span key={category.label} className={`context-seg context-seg-${toneOf(category.label)}`} style={{ width: `${usedBar(category.tokens)}%` }} />)}
                        <span className="context-seg context-seg-other" style={{ width: `${usedBar(breakdown.remainder)}%` }} />
                        <span className="context-seg context-seg-reserve" style={{ width: `${width(breakdown.reserve ?? 0)}%` }} />
                        <span className="context-seg context-seg-free" style={{ width: `${width(breakdown.free ?? 0)}%` }} />
                        {breakdown.trigger === undefined ? null : <span className="context-trigger" style={{ left: `${width(breakdown.trigger)}%` }} />}
                    </div>}
                    <div className="context-view-rows">
                        {breakdown.categories.map((category) => <CategoryRow key={category.label} category={category} tone={toneOf(category.label)} percentage={percent(category.tokens)} expanded={expanded.has(category.label as ContextPagePart)} onToggle={() => toggle(category.label as ContextPagePart)} page={report.pages[category.label as ContextPagePart]} partial={breakdown.partial} onPage={(cursor) => report.loadPage(category.label as ContextPagePart, cursor)} />)}
                        {breakdown.remainder > 0 ? <StaticRow label="Unattributed" tokens={breakdown.remainder} percentage={percent(breakdown.remainder)} tone="other" /> : null}
                        {breakdown.reserve === undefined ? null : <StaticRow label="Compaction reserve" tokens={breakdown.reserve} percentage={percent(breakdown.reserve)} tone="reserve" />}
                        {breakdown.free === undefined ? null : <StaticRow label="Free space" tokens={breakdown.free} percentage={percent(breakdown.free)} tone="free" />}
                    </div>
                    {report.summary?.projection_available === true ? <>
                        <DetailGroup label="Instruction files" part="instruction-files" expanded={expanded.has("instruction-files")} onToggle={() => toggle("instruction-files")} page={report.pages["instruction-files"]} onPage={(cursor) => report.loadPage("instruction-files", cursor)} />
                        <DetailGroup label="Large messages and reads" part="large-reads" expanded={expanded.has("large-reads")} onToggle={() => toggle("large-reads")} page={report.pages["large-reads"]} onPage={(cursor) => report.loadPage("large-reads", cursor)} />
                    </> : null}
                </>}
                <div className="context-view-footer">
                    <span>{session.watch.compaction?.phase === "started" ? "Compacting…" : breakdown?.trigger === undefined ? "Compaction threshold unavailable" : `Auto-compact at ${tokenCount(breakdown.trigger)}`}</span>
                    {canStart(session.watch) ? <StartSessionButton onStart={session.start} /> : <button type="button" className="button button-primary" disabled={session.watch.compaction?.phase === "started"} onClick={() => requestCompaction(session)}>Compact session</button>}
                </div></> : null}
            </section>
        </div>
    );
}

function StaticRow({ label, tokens, percentage, tone }: { readonly label: string; readonly tokens: number; readonly percentage: string | undefined; readonly tone: string }) {
    return <div className="context-view-row" title={tone === "reserve" ? "Unused window beyond the compaction check" : tone === "free" ? "Space before the compaction check" : undefined}><span className={`context-swatch context-seg-${tone}`} /><span className="context-view-label">{label}</span><span>{tokenCount(tokens)}</span>{percentage === undefined ? null : <span className="context-view-percent">{percentage}</span>}</div>;
}

interface PageProps {
    readonly page: ContextReportPageState | undefined;
    readonly onPage: (cursor?: { readonly component: number; readonly part: number }) => void;
}

function CategoryRow({ category, tone, percentage, expanded, onToggle, page, partial, onPage }: PageProps & { readonly category: ContextCategory; readonly tone: string; readonly percentage: string | undefined; readonly expanded: boolean; readonly onToggle: () => void; readonly partial: boolean }) {
    return <div>
        <button type="button" className="context-view-row context-view-category" aria-expanded={expanded} onClick={onToggle}>
            <span className={`context-swatch context-seg-${tone}`} /><span className="context-view-label">{expanded ? "▾" : "▸"} {category.label}</span><span>{tokenCount(category.tokens)}</span>{percentage === undefined ? null : <span className="context-view-percent">{percentage}</span>}
        </button>
        {expanded ? partial ? <div className="context-view-detail">
            {category.items.slice(0, DETAIL_LIMIT).map((item, index) => <div className="context-view-detail-row" key={`${item.id}-${index}`}><span title={item.displayName}>{item.displayName}</span><span>{tokenCount(item.estimatedTokens)}</span></div>)}
            {category.items.length > DETAIL_LIMIT ? <p className="context-view-note">Showing {DETAIL_LIMIT} of {category.items.length} available items.</p> : null}
        </div> : <PageDetails page={page} onPage={onPage} /> : null}
    </div>;
}

function DetailGroup({ label, expanded, onToggle, page, onPage }: PageProps & { readonly label: string; readonly part: ContextPagePart; readonly expanded: boolean; readonly onToggle: () => void }) {
    return <div>
        <button type="button" className="context-view-category context-view-disclosure" aria-expanded={expanded} onClick={onToggle}>{expanded ? "▾" : "▸"} {label}</button>
        {expanded ? <PageDetails page={page} onPage={onPage} /> : null}
    </div>;
}

function PageDetails({ page, onPage }: PageProps) {
    if (page === undefined || page.status === "loading") return <p className="context-view-note">Loading details.</p>;
    if (page.status === "unavailable" || page.page === undefined) return <p className="context-view-note">Details are unavailable.</p>;
    return <div className="context-view-detail">
        {page.page.items.length === 0 ? <p className="context-view-note">No recorded items.</p> : null}
        {page.page.items.map((item, index) => <div className="context-view-detail-row" key={`${item.id ?? item.name}-${index}`}><span title={item.path ?? item.name}>{item.scope === undefined ? "" : `${item.scope}: `}{item.path ?? item.name}{item.truncated ? " (truncated)" : ""}</span><span>{tokenCount(item.estimatedTokens)}</span></div>)}
        {page.page.next === undefined ? null : <button type="button" className="context-toggle" onClick={() => onPage(page.page?.next)}>Next page</button>}
        {page.first ? null : <button type="button" className="context-toggle" onClick={() => onPage()}>First page</button>}
    </div>;
}
