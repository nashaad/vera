import { useEffect, useRef, useState } from "react";

import type { ContextPagePart } from "../../../../src/core-extensions/context/context-data.ts";

import { BranchIcon, FolderIcon, LaptopIcon } from "../components/Icons.tsx";
import { useBranch } from "../composer/useBranch.ts";
import { deviceLabel } from "../pages/devices.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import type { UsageLifetime } from "../protocol/bridge.ts";
import { folderName } from "../protocol/sessionGroups.ts";
import { useProjectSession } from "../projects/followSession.ts";
import { type ActiveSession } from "../session/activeSession.ts";
import { requestCompaction } from "../session/compact.ts";
import { canStart } from "../session/liveSession.ts";
import { tokenCount } from "../session/notices.ts";
import { StartSessionButton } from "../session/StartSession.tsx";
import type { ContextState } from "../session/model.ts";
import { useContextReport, type ContextReportPageState, type ContextReportState } from "../session/useContextReport.ts";
import { uiPlatform } from "../session/windows-paths.ts";
import { contextBreakdown, contextRows, type ContextCategory } from "./context-data.ts";
import { ContextToolsSection } from "./ContextToolsSection.tsx";
import { HOST_CAPABILITY_SESSION_FOLDERS } from "../session/model.ts";
import { LinkedFoldersSection } from "./LinkedFoldersSection.tsx";
import type { ViewProps } from "./env.tsx";
import { useOpenToolGroup } from "./useOpenToolGroup.ts";

const DETAIL_LIMIT = 30;

interface LifetimeState {
    readonly status: "loading" | "ready" | "unavailable";
    readonly value?: UsageLifetime;
}

export function ContextView(props: ViewProps) {
    const session = useProjectSession();
    if (session === undefined) return <p className="view-empty">Open a session to see its context.</p>;
    return <ContextBody key={session.agentId} session={session} visible={props.visible} />;
}

// The total and the category split change together, so a new message never adds a row for the difference.
// The host can answer from a newer measurement than the report was read for, so a live one that matches wins.
function measurementShown(live: ContextState | undefined, report: ContextReportState): ContextState | undefined {
    if (live === undefined || report.measured === undefined) return live;
    const counted = report.summary?.categories.reduce((total, category) => total + category.tokens, 0);
    return live.tokens === counted ? live : report.measured;
}

function ContextBody({ session, visible }: { readonly session: ActiveSession; readonly visible: boolean }) {
    const [expanded, setExpanded] = useState<ReadonlySet<ContextPagePart>>(new Set());
    const [contextExpanded, setContextExpanded] = useState(true);
    const [turnEnd, setTurnEnd] = useState(0);
    const [includeSubagents, setIncludeSubagents] = useState(false);
    const [lifetime, setLifetime] = useState<LifetimeState>({ status: "loading" });
    const [compactionEnd, setCompactionEnd] = useState(0);
    const lastStatus = useRef(session.watch.status);
    const lastCompactionPhase = useRef(session.watch.compaction?.phase);
    const resetPages = useRef<Partial<Record<ContextPagePart, number>>>({});
    const lifetimeRequest = useRef(0);
    const links = usePageLinks();
    const usagePage = links.pageServer?.pages.find((page) => page.path === "/usage");
    const branch = useBranch(session.bridge, session.chat ? undefined : session.folder);
    const report = useContextReport(session, visible);
    const context = measurementShown(session.watch.context, report);
    useEffect(() => {
        const ended = lastStatus.current !== "idle" && session.watch.status === "idle";
        lastStatus.current = session.watch.status;
        if (ended) setTurnEnd((value) => value + 1);
    }, [session.watch.status]);
    useEffect(() => {
        const phase = session.watch.compaction?.phase;
        if (phase === "finished" && lastCompactionPhase.current !== "finished") {
            setCompactionEnd((value) => value + 1);
        }
        lastCompactionPhase.current = phase;
    }, [session.watch.compaction?.phase]);
    useEffect(() => {
        if (!visible) return;
        const usageLifetime = window.veraDesktop?.usageLifetime;
        if (usageLifetime === undefined) {
            setLifetime({ status: "unavailable" });
            return;
        }
        const request = ++lifetimeRequest.current;
        void usageLifetime(session.agentId, includeSubagents).then((result) => {
            if (lifetimeRequest.current !== request) return;
            setLifetime(result.ok ? { status: "ready", value: result.lifetime } : { status: "unavailable" });
        }).catch(() => {
            if (lifetimeRequest.current === request) setLifetime({ status: "unavailable" });
        });
    }, [session.agentId, includeSubagents, turnEnd, compactionEnd, visible]);
    const changeScope = (subagents: boolean): void => {
        // The old scope's totals must not read as the new one's; a recount of the same scope keeps them.
        setLifetime({ status: "loading" });
        setIncludeSubagents(subagents);
    };
    const openUsage = (): void => {
        if (usagePage === undefined) return;
        links.openExact({
            page: usagePage,
            path: `/usage?session=${encodeURIComponent(session.agentId)}&window=all`,
        });
    };
    const lifetimeValue = (format: (value: UsageLifetime) => string): string => lifetime.value === undefined ? "—" : format(lifetime.value);
    useEffect(() => {
        if (report.summary === undefined) return;
        for (const part of expanded) {
            const inventory = part === "extension-tool-inventory" || part === "custom-agent-inventory";
            if (!inventory && report.summary.projection_available !== true) continue;
            const page = report.pages[part];
            if (page !== undefined && page.requested === report.summary.snapshot) continue;
            if (page?.first === false) {
                // A section paged past its first page survives a background refresh until the turn ends.
                if (turnEnd === 0 || resetPages.current[part] === turnEnd) continue;
                resetPages.current[part] = turnEnd;
            }
            report.loadPage(part);
        }
    }, [expanded, report.summary, report.pages, report.loadPage, turnEnd]);
    const toggle = (label: ContextPagePart): void => {
        if (expanded.has(label)) {
            report.releasePage(label);
            delete resetPages.current[label];
        }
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
    const rows = breakdown === undefined ? [] : contextRows(breakdown);
    const inventory = report.summary?.inventory;
    const toolGroups = inventory?.tool_groups;
    const openTools = useOpenToolGroup({
        summary: report.summary,
        page: report.pages["tool-inventory"],
        loadPage: report.loadPage,
        releasePage: report.releasePage,
        refreshSummary: report.refreshSummary,
        turnEnd,
    });
    const inventoryRows = [
        // The Tools section counts extension tools itself when the host sends its groups.
        { part: "extension-tool-inventory" as const, label: "Extension tools", count: toolGroups === undefined ? inventory?.extension_tools : undefined },
        { part: "custom-agent-inventory" as const, label: "Custom agents", count: inventory?.custom_agents },
    ].flatMap((row) => row.count === undefined || row.count <= 0 ? [] : [{ ...row, count: row.count }]);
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
            {session.watch.capabilities.includes(HOST_CAPABILITY_SESSION_FOLDERS)
                ? <LinkedFoldersSection session={session} />
                : null}
            <section className="context-view-section">
                <h3><button type="button" className="context-section-toggle" aria-expanded={contextExpanded} onClick={() => {
                    if (contextExpanded) {
                        for (const part of expanded) report.releasePage(part);
                        setExpanded(new Set());
                    }
                    setContextExpanded(!contextExpanded);
                }}>{contextExpanded ? "▾" : "▸"} Context window</button></h3>
                {contextExpanded ? <>{context === undefined || breakdown === undefined ? <p className="context-empty">No measurement yet.</p> : <>
                    <div className="context-view-summary" title="Percentages are of the whole context window"><span>{capacity === undefined ? tokenCount(context.tokens) + " tokens" : `${Math.round(context.tokens / capacity * 100)}% used`}</span><span>{capacity === undefined ? "" : `${tokenCount(context.tokens)} / ${tokenCount(capacity)}`}</span></div>
                    <p className="context-view-note">Total {context.estimated ? "estimated" : "measured"}{report.summary?.projection_available === false ? ". No category split in this snapshot." : `; category estimates${breakdown.partial ? " (partial)" : ""}.`}</p>
                    {capacity === undefined ? null : <div className="context-bar context-view-bar" aria-hidden="true">
                        {rows.map((row) => <span key={row.label} className={`context-seg context-seg-${row.tone}`} style={{ width: `${row.tone === "reserve" || row.tone === "free" ? width(row.tokens) : usedBar(row.tokens)}%` }} />)}
                        {breakdown.trigger === undefined ? null : <span className="context-trigger" style={{ left: `${width(breakdown.trigger)}%` }} />}
                    </div>}
                    <div className="context-view-rows">
                        {rows.map((row) => row.category === undefined
                            ? <StaticRow key={row.label} label={row.label} tokens={row.tokens} percentage={percent(row.tokens)} tone={row.tone} gap={row.tone === "free"} />
                            : <CategoryRow key={row.label} category={row.category} tone={row.tone} percentage={percent(row.tokens)} expanded={expanded.has(row.category.label)} onToggle={() => toggle(row.category!.label)} page={report.pages[row.category.label]} partial={breakdown.partial} onPage={(cursor) => report.loadPage(row.category!.label, cursor)} />)}
                    </div>
                    {report.summary?.projection_available === true ? <>
                        <DetailGroup label="Instruction files" part="instruction-files" expanded={expanded.has("instruction-files")} onToggle={() => toggle("instruction-files")} page={report.pages["instruction-files"]} onPage={(cursor) => report.loadPage("instruction-files", cursor)} />
                        <DetailGroup label="Large messages and reads" part="large-reads" expanded={expanded.has("large-reads")} onToggle={() => toggle("large-reads")} page={report.pages["large-reads"]} onPage={(cursor) => report.loadPage("large-reads", cursor)} />
                    </> : null}
                    {inventoryRows.length === 0 ? null : <div className="context-view-inventory">
                        {inventoryRows.map((row) => <InventoryRow key={row.part} label={row.label} part={row.part} count={row.count} expanded={expanded.has(row.part)} onToggle={() => toggle(row.part)} page={report.pages[row.part]} onPage={(cursor) => report.loadPage(row.part, cursor)} />)}
                    </div>}
                </>}
            </> : null}
            </section>
            {toolGroups === undefined ? null : <ContextToolsSection groups={toolGroups} omitted={inventory?.tool_groups_omitted ?? 0} tools={openTools} />}
            <section className="context-view-section">
                <h3>Session lifetime</h3>
                <div className="context-lifetime-rows">
                    <LifetimeRow label="Input tokens" value={lifetimeValue((value) => tokenCount(value.inputTokens))} />
                    <LifetimeRow label="Output tokens" value={lifetimeValue((value) => tokenCount(value.outputTokens))} />
                    <LifetimeRow label="Model calls" value={lifetimeValue((value) => value.calls.toLocaleString())} />
                    <LifetimeRow label="Compactions" value={lifetimeValue((value) => value.compactions.toLocaleString())} />
                </div>
                <label className="context-lifetime-row context-lifetime-option"><span>Include subagents</span><input type="checkbox" checked={includeSubagents} onChange={(event) => changeScope(event.target.checked)} /></label>
                <button type="button" className="context-lifetime-link" disabled={usagePage === undefined} onClick={openUsage}>Open Usage</button>
                {lifetime.status === "unavailable" ? <p className="context-lifetime-note">Session totals unavailable.</p> : null}
            </section>
            {contextExpanded ? <section className="context-view-section">
                <div className="context-view-footer">
                    <span>{session.watch.compaction?.phase === "started" ? "Compacting…" : breakdown?.trigger === undefined ? "Compaction threshold unavailable" : `Automatic compaction is checked at ${tokenCount(breakdown.trigger)}`}</span>
                    {canStart(session.watch) ? <StartSessionButton onStart={session.start} /> : <button type="button" className="button button-primary" disabled={session.watch.compaction?.phase === "started"} onClick={() => requestCompaction(session)}>Compact session</button>}
                </div>
            </section> : null}
        </div>
    );
}

function LifetimeRow({ label, value }: { readonly label: string; readonly value: string }) {
    return <div className="context-lifetime-row"><span>{label}</span><span className="context-lifetime-value">{value}</span></div>;
}

function StaticRow({ label, tokens, percentage, tone, gap }: { readonly label: string; readonly tokens: number; readonly percentage: string | undefined; readonly tone: string; readonly gap?: boolean }) {
    return <div className={`context-view-row${gap ? " context-view-row-gap" : ""}`} title={tone === "reserve" ? "Unused window beyond the compaction check" : undefined}><span className={`context-swatch context-seg-${tone}`} /><span className="context-view-label">{label}</span><span>{tokenCount(tokens)}</span>{percentage === undefined ? null : <span className="context-view-percent">{percentage}</span>}</div>;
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

function InventoryRow({ label, part, count, expanded, onToggle, page, onPage }: PageProps & { readonly label: string; readonly part: ContextPagePart; readonly count: number; readonly expanded: boolean; readonly onToggle: () => void }) {
    return <div>
        <button type="button" className="context-view-row context-view-category" aria-expanded={expanded} onClick={onToggle}><span aria-hidden="true">{expanded ? "▾" : "▸"}</span><span className="context-view-label">{label}</span><span>{count.toLocaleString()}</span></button>
        {expanded ? <PageDetails page={page} onPage={onPage} showTokens={false} /> : null}
    </div>;
}

function PageDetails({ page, onPage, showTokens = true }: PageProps & { readonly showTokens?: boolean }) {
    if (page?.page === undefined) {
        // A stale answer starts another read, so it shows as loading.
        if (page?.status === "loading" || page?.stale) return <p className="context-view-note">Loading details.</p>;
        return <p className="context-view-note">Details are unavailable.</p>;
    }
    return <div className="context-view-detail">
        {page.page.items.length === 0 ? <p className="context-view-note">No recorded items.</p> : null}
        {page.page.items.map((item, index) => <div className={`context-view-detail-row${showTokens ? "" : " context-inventory-detail"}`} key={`${item.id ?? item.name}-${index}`}><span title={item.description ?? item.path ?? item.name}>{item.scope === undefined ? "" : `${item.scope}: `}{item.path ?? item.name}{item.truncated ? " (truncated)" : ""}</span>{showTokens ? <span>{tokenCount(item.estimatedTokens)}</span> : null}</div>)}
        {page.page.next === undefined ? null : <button type="button" className="context-toggle" onClick={() => onPage(page.page?.next)}>Next page</button>}
        {page.first ? null : <button type="button" className="context-toggle" onClick={() => onPage()}>First page</button>}
    </div>;
}
