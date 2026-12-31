import type { SessionSearchRequest, SessionSearchResult } from "../../ui/src/protocol/bridge.ts";
import { sessionSearchTask, type SessionSearchTask } from "./session-search/task-protocol.ts";

const UNFINISHED: SessionSearchResult = { ok: false, reason: "The search did not finish." };

export type RunSessionSearch = (task: SessionSearchTask, signal: AbortSignal) => Promise<SessionSearchResult>;

// Only the newest query matters: it cancels the running search, and a query that was still waiting never starts.
export class SessionSearches {
    private latest: AbortController | undefined;
    private previous: Promise<unknown> = Promise.resolve();

    constructor(private readonly run: RunSessionSearch) {}

    search(request: SessionSearchRequest): Promise<SessionSearchResult> {
        this.latest?.abort();
        const current = new AbortController();
        this.latest = current;
        const reply = this.previous.then(() => current.signal.aborted
            ? UNFINISHED
            : this.run(sessionSearchTask(request), current.signal).catch(() => UNFINISHED));
        this.previous = reply;
        return reply;
    }
}
