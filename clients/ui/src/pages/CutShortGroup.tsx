import { createContext, useContext } from "react";

import { relativeTime, type SessionRow } from "../protocol/sessions.ts";
import type { CutShortState } from "../state/useCutShort.ts";
import type { Route } from "./routes.ts";
import { shortSessionId } from "../../../../src/session-id.ts";

export const CutShortContext = createContext<CutShortState | undefined>(undefined);

export function CutShortGroup({ attached, rows, navigate }: {
    readonly attached: boolean;
    readonly rows: readonly SessionRow[];
    readonly navigate: (route: Route) => void;
}) {
    const state = useContext(CutShortContext);
    if (state === undefined || state.records.length === 0 || !attached) return null;
    const { records, busy, failed, dismiss } = state;
    return <section className="cut-short" aria-label="Cut short">
        <div className="cut-short-head">
            <h2>Cut short <span className="section-count">{records.length}</span></h2>
            <button type="button" className="ghost-btn" disabled={busy} onClick={() => void dismiss()}>Dismiss all</button>
        </div>
        {failed ? <p role="alert">Could not dismiss the cut-short list. Try again.</p> : null}
        <div className="cut-short-list">
            {records.map((record) => {
                const title = rows.find((row) => row.id === record.session_id)?.name ?? shortSessionId(record.session_id);
                return <button type="button" className="cut-short-row" key={record.session_id}
                    onClick={() => navigate({ kind: "session", agentId: record.session_id, title })}>
                    <span>{title}</span><span>{relativeTime(Date.parse(record.at), Date.now())}</span>
                </button>;
            })}
        </div>
    </section>;
}
