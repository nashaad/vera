import { useEffect, useId, useRef, useState, type CSSProperties } from "react";

import { BranchIcon, ChevronRightIcon } from "../components/Icons.tsx";
import type { WorkRowFacts } from "../protocol/client.ts";
import { MESSAGE_SESSIONS_MAX_IDS } from "../protocol/message-sessions.ts";
import { rowFolderName, rowFolderPath } from "../protocol/sessionGroups.ts";
import type { SessionIcon as SavedSessionIcon } from "../protocol/session-tags.ts";
import { SessionIcon } from "../session/SessionIcon.tsx";
import { tokenCount } from "../session/notices.ts";
import { MESSAGE_ALL_NO_RECIPIENTS, MESSAGE_ALL_TOO_MANY } from "../session/messageAll.ts";
import { useMessageAllCount } from "../session/messageAllList.ts";
import { useFinished } from "../state/finished.ts";
import { NOW_TICK_MS } from "../state/frameBudget.ts";
import { useSessionTags } from "../state/useSessionTags.ts";
import { setWorkGrouping, useWorkGrouping } from "../state/useSidebarGrouping.ts";
import { useWorkDetails } from "../state/useWorkDetails.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { EmptyState } from "./Page.tsx";
import { PageTitleRow, TitledPage } from "./TitledPage.tsx";
import { MessageAllAction, MessageAllControl } from "./MessageAllControl.tsx";
import { CutShortGroup } from "./CutShortGroup.tsx";
import { useRouter } from "./router.tsx";
import { runningDetail, waitingDetail, workBuckets, type WorkRowView } from "./workBuckets.ts";

function useNow(): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), NOW_TICK_MS);
        return () => window.clearInterval(timer);
    }, []);
    return now;
}

export function ContextMeter({ context }: { readonly context: WorkRowFacts["context"] }) {
    if (context === undefined) return null;
    if (context.window === undefined || context.window <= 0) {
        return <span className="work-context" aria-label={`Context ${context.used} tokens`}>{tokenCount(context.used)} tokens</span>;
    }
    const percent = Math.round((context.used / context.window) * 100);
    const fill = Math.max(0, Math.min(percent, 100));
    return (
        <span className="work-context" aria-label={`Context ${percent}%`}>
            <span className="work-context-track" aria-hidden="true">
                <span className="work-context-fill" style={{ width: `${fill}%` }} />
            </span>
            <span>{percent}%</span>
        </span>
    );
}

function WorkRow({ row, facts, now, maxDepth, desktop, icon }: {
    readonly row: WorkRowView;
    readonly facts: WorkRowFacts | undefined;
    readonly now: number;
    readonly maxDepth: number;
    readonly desktop: boolean;
    readonly icon?: SavedSessionIcon;
}) {
    const { navigate } = useRouter();
    const running = row.state === "running" || row.state === "needs-you";
    const detail = row.state === "running" ? runningDetail(facts?.turn_started_at, now)
        : row.state === "needs-you" ? waitingDetail(facts?.waiting_started_at, now)
            : row.detail;
    const style = { "--work-depth": row.depth, "--work-indent": `${45 / Math.max(maxDepth, 1)}%` } as CSSProperties;
    return (
        <li className="work-row-item" data-nested={row.depth > 0} style={style}>
            {[...row.continuationDepths, ...(row.hasNextSibling ? [row.depth] : [])].map((depth) => (
                <span
                    key={depth}
                    className="work-tree-continuation"
                    data-start={depth === row.depth}
                    style={{ "--work-line-depth": depth } as CSSProperties}
                    aria-hidden="true"
                />
            ))}
            <button
                type="button"
                className="list-row work-row"
                data-session={row.id}
                data-status={row.status}
                data-state={row.state}
                onClick={() => navigate({ kind: "session", agentId: row.id, title: row.name })}
            >
                <span className="session-dot" data-running={running} aria-hidden="true" />
                <span className="list-row-body">
                    <span className="list-row-name">
                        {desktop && row.parentId !== undefined ? <SessionIcon sessionId={row.id} subagent icon={icon} className="session-row-icon" /> : null}
                        <span className="list-row-title">{row.name}</span>
                    </span>
                    <span className="work-row-detail">
                        {facts?.last_tool === undefined ? null : <span className="work-tool">Last tool: {facts.last_tool.name}</span>}
                        <span className="badge" title={rowFolderPath(row)}>{rowFolderName(row)}</span>
                        {facts?.branch === undefined ? null : <span className="work-branch"><BranchIcon />{facts.branch}</span>}
                        <span className="work-state">{detail}</span>
                    </span>
                </span>
                <ContextMeter context={facts?.context} />
                <ChevronRightIcon className="list-row-go" />
            </button>
        </li>
    );
}

export function WorkPage() {
    const { connection, getWorkRows, listAgents } = useViewEnvironment();
    const messageAllCount = useMessageAllCount(connection.phase === "attached", connection.sessionRows, listAgents);
    const [messageAllOpen, setMessageAllOpen] = useState(false);
    const [messageAllBusy, setMessageAllBusy] = useState(false);
    const messageAllSending = useRef(false);
    const messageAllReasonId = useId();
    const messageAllBridge = typeof window === "undefined" ? undefined : window.veraDesktop;
    const messageAllReason = messageAllCount === undefined ? undefined
        : messageAllCount === 0 ? MESSAGE_ALL_NO_RECIPIENTS
            : messageAllCount > MESSAGE_SESSIONS_MAX_IDS ? MESSAGE_ALL_TOO_MANY
                : messageAllBridge === undefined ? "Message all is unavailable in this window." : undefined;
    const { navigate } = useRouter();
    const tags = useSessionTags();
    const desktop = window.veraDesktop !== undefined;
    const now = useNow();
    const finished = useFinished(now);
    const grouping = useWorkGrouping();
    const buckets = workBuckets(connection.sessionRows ?? [], finished, now, grouping);
    const details = useWorkDetails(buckets.flatMap((bucket) => bucket.rows.map((row) => row.id)), connection.phase === "attached", getWorkRows);
    return (
        <TitledPage>
            <PageTitleRow title="Work">
                <MessageAllAction
                    count={messageAllCount}
                    open={messageAllOpen}
                    busy={messageAllBusy}
                    unavailableReason={messageAllReason}
                    reasonId={messageAllReasonId}
                    onToggle={() => { if (!messageAllSending.current) setMessageAllOpen(!messageAllOpen); }}
                />
            </PageTitleRow>
            <p className="page-lede">Every session that needs you, is running, or just finished.</p>
            <MessageAllControl
                count={messageAllCount}
                listAgents={listAgents}
                bridge={messageAllBridge}
                open={messageAllOpen}
                busy={messageAllBusy}
                unavailableReason={messageAllReason}
                reasonId={messageAllReasonId}
                sending={messageAllSending}
                setOpen={setMessageAllOpen}
                setBusy={setMessageAllBusy}
            />
            <CutShortGroup attached={connection.phase === "attached"} rows={connection.sessionRows ?? []} navigate={navigate} />
            <div className="work-grouping" role="group" aria-label="Group by">
                <span>Group by</span>
                <button type="button" aria-pressed={grouping === "state"} onClick={() => setWorkGrouping("state")}>State</button>
                <button type="button" aria-pressed={grouping === "folder"} onClick={() => setWorkGrouping("folder")}>Folder</button>
            </div>
            {buckets.length === 0 ? (
                <>
                    <EmptyState title="Nothing is waiting on you">
                        A session shows here while it works, when it stops for you, and for an hour after it finishes.
                    </EmptyState>
                    <div className="work-empty-actions">
                        <button type="button" className="solid-btn" onClick={() => navigate({ kind: "home" })}>
                            New chat
                        </button>
                    </div>
                </>
            ) : buckets.map((bucket) => {
                const maxDepth = bucket.rows.reduce((max, item) => Math.max(max, item.depth), 0);
                return <section key={bucket.id} data-bucket={bucket.id}>
                    <h2 className="section-title" data-tone={bucket.warn ? "warn" : undefined} title={bucket.workspace}>
                        {bucket.title} <span className="section-count">{bucket.rows.length}</span>
                    </h2>
                    {bucket.note === "" ? null : <p className="section-note">{bucket.note}</p>}
                    <ul className="list">
                        {bucket.rows.map((row) => (
                            <WorkRow
                                key={row.id}
                                row={row}
                                facts={details[row.id]}
                                now={now}
                                maxDepth={maxDepth}
                                desktop={desktop}
                                icon={tags.sessions[row.id]?.icon}
                            />
                        ))}
                    </ul>
                </section>;
            })}
        </TitledPage>
    );
}
