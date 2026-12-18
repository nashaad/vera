import { isHostMintedSessionId, shortSessionId } from "../../src/session-id.ts";

export interface SessionLabelFacts {
    readonly title?: string;
    readonly handle?: string;
    readonly id: string;
}

/** An empty title counts as no title, so a session never shows a blank label. */
export function sessionLabel(session: SessionLabelFacts): string {
    if (session.title) return session.title;
    if (session.handle) {
        return isHostMintedSessionId(session.handle) ? shortSessionId(session.handle) : session.handle;
    }
    return shortSessionId(session.id);
}
