import { useEffect, useRef, useState } from "react";

import type { SessionSearchResult } from "../protocol/bridge.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { mergeMatches, titleMatches, type SearchRow } from "../pages/search.ts";

const SEARCH_DEBOUNCE_MS = 200;
const EVERYWHERE = { workspace: undefined, agentId: undefined } as const;

export interface SessionContentSearch {
    readonly rows: readonly SearchRow[];
    readonly pending: boolean;
    readonly failure: string | undefined;
    readonly truncated: boolean;
}

interface Answer {
    readonly query: string;
    readonly result: SessionSearchResult;
}

// The Search page's search: the host matches titles and what was said, and listed titles fill in.
// Nothing is asked while `enabled` is false, so a tab that is not shown costs no request.
export function useSessionContentSearch(typed: string, listed: readonly SessionRow[], enabled: boolean): SessionContentSearch {
    const [query, setQuery] = useState("");
    const [answer, setAnswer] = useState<Answer>();
    const requests = useRef(0);

    useEffect(() => {
        const timer = window.setTimeout(() => setQuery(typed.trim()), SEARCH_DEBOUNCE_MS);
        return () => window.clearTimeout(timer);
    }, [typed]);

    useEffect(() => {
        const id = requests.current + 1;
        requests.current = id;
        if (!enabled || query.length === 0) return;
        const land = (result: SessionSearchResult) => {
            if (requests.current === id) setAnswer({ query, result });
        };
        const bridge = window.veraDesktop;
        if (bridge === undefined) {
            land({ ok: false, reason: "This window has no host bridge." });
            return;
        }
        bridge.searchSessions({ query }).then(land, () => land({ ok: false, reason: "The search did not finish." }));
    }, [query, enabled]);

    const wanted = typed.trim();
    if (!enabled || wanted.length === 0) return { rows: [], pending: false, failure: undefined, truncated: false };
    const current = answer !== undefined && answer.query === wanted ? answer : undefined;
    const hostMatches = current !== undefined && current.result.ok ? current.result.matches : [];
    return {
        rows: mergeMatches(hostMatches, titleMatches(listed, wanted, EVERYWHERE), listed),
        pending: current === undefined,
        failure: current !== undefined && !current.result.ok ? current.result.reason : undefined,
        truncated: current !== undefined && current.result.ok && current.result.truncated,
    };
}
