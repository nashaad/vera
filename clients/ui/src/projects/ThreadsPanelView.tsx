import { useEffect, useState } from "react";

import { CheckIcon, MoreIcon } from "../components/Icons.tsx";
import { relativeTime } from "../protocol/sessions.ts";
import type { ProjectPanelThreadGroup, ProjectPanelThreadRow } from "./panel-protocol.ts";

const RELATIVE_TICK_MS = 60_000;

function StateIcon({ group }: { readonly group: ProjectPanelThreadRow["group"] }) {
    return <span className="thread-state" data-state={group} aria-hidden="true">{
        group === "waiting" ? "!" : group === "review" ? <CheckIcon /> : ""
    }</span>;
}

// The panel's thread list with no store reads: every row and its unread mark arrive in the snapshot.
export function ThreadsPanelView({ groups, onOpenThread, onThreadMenu }: {
    readonly groups: readonly ProjectPanelThreadGroup[];
    readonly onOpenThread: (threadId: string) => void;
    readonly onThreadMenu: (threadId: string, anchor: { readonly x: number; readonly y: number }) => void;
}) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), RELATIVE_TICK_MS);
        return () => window.clearInterval(timer);
    }, []);
    if (groups.length === 0) return <div className="project-empty">
        <p className="project-empty-title">No threads yet.</p>
        <p className="project-empty-text">Ask the coordinator for some work and it shows up here.</p>
    </div>;
    return <div className="threads-panel">
        <div className="threads-scroll">
            {groups.map((group) => <section key={group.id} className="thread-group" data-thread-group={group.id}>
                <h3 className="thread-group-title">{group.title} <span className="thread-group-count">· {group.threads.length}</span></h3>
                <ul className="thread-list">
                    {group.threads.map((thread) => <li key={thread.id} className="thread-row" data-thread={thread.id}>
                        <button type="button" className="thread-row-main" onClick={() => onOpenThread(thread.id)} title={thread.name}>
                            <StateIcon group={group.id} />
                            <span className="thread-row-copy">
                                <span className="thread-row-title">{thread.name}{thread.resolved ? (
                                    <span className="thread-resolved-mark" role="img" aria-label="Resolved" title="Resolved"><CheckIcon /></span>
                                ) : null}</span>
                                <span className="thread-row-summary">{thread.summary}</span>
                            </span>
                            <span className="thread-row-age">{thread.updatedAt === undefined ? "" : relativeTime(thread.updatedAt, now)}</span>
                            {thread.unread ? <span className="thread-unread" role="img" aria-label="Unread" /> : null}
                        </button>
                        <button type="button" className="thread-row-more icon-button" aria-label={`Actions for ${thread.name}`}
                            title="Actions" onClick={(event) => {
                                const box = event.currentTarget.getBoundingClientRect();
                                onThreadMenu(thread.id, { x: box.left, y: box.bottom });
                            }}>
                            <MoreIcon />
                        </button>
                    </li>)}
                </ul>
            </section>)}
        </div>
    </div>;
}
