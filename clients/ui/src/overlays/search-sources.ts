import { useEffect, useRef, useState } from "react";

import type { ArcProjectSummary, ArcTaskSummary } from "../../../../packages/arc/src/types.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import type { ArtifactListing, NotesSearchMethod, NotesSearchNote, ScheduleListing } from "../protocol/palette-sources.ts";

const DEBOUNCE_MS = 200;
const TASK_LIMIT = 20;
const PROJECT_LIMIT = 200;

export interface Listed<T> {
    readonly items: readonly T[];
    readonly pending: boolean;
    readonly failure: string | undefined;
}

const NOTHING: Listed<never> = { items: [], pending: false, failure: undefined };

type Load<T> = (bridge: DesktopBridge) => Promise<{ readonly ok: true; readonly items: readonly T[] } | { readonly ok: false; readonly reason: string }>;

function bridgeOf(): DesktopBridge | undefined {
    return window.veraDesktop as DesktopBridge | undefined;
}

// Asks once, the first time its tab is shown while the palette is open; the palette filters in the window.
function useOnce<T>(enabled: boolean, load: Load<T>): Listed<T> {
    const [state, setState] = useState<Listed<T> | undefined>();
    const loadRef = useRef(load);
    loadRef.current = load;
    const asked = useRef(false);
    useEffect(() => {
        if (!enabled || asked.current) return;
        asked.current = true;
        const bridge = bridgeOf();
        if (bridge === undefined) {
            setState({ items: [], pending: false, failure: "This window has no host bridge." });
            return;
        }
        setState({ items: [], pending: true, failure: undefined });
        loadRef.current(bridge).then(
            (result) => setState(result.ok ? { items: result.items, pending: false, failure: undefined } : { items: [], pending: false, failure: result.reason }),
            () => setState({ items: [], pending: false, failure: "The list did not load." }),
        );
    }, [enabled]);
    return enabled ? state ?? { items: [], pending: true, failure: undefined } : NOTHING;
}

export function useArtifacts(enabled: boolean): Listed<ArtifactListing> {
    return useOnce(enabled, async (bridge) => {
        const result = await bridge.listArtifacts();
        return result.ok ? { ok: true, items: result.artifacts } : result;
    });
}

export function useSchedules(enabled: boolean): Listed<ScheduleListing> {
    return useOnce(enabled, async (bridge) => {
        const result = await bridge.listSchedules();
        return result.ok ? { ok: true, items: result.schedules } : result;
    });
}

export function useArcProjects(enabled: boolean): Listed<ArcProjectSummary> {
    return useOnce(enabled, async (bridge) => {
        const reply = await bridge.arc("list_projects", { options: { limit: PROJECT_LIMIT } });
        return reply.ok ? { ok: true, items: reply.result.items } : { ok: false, reason: reply.message };
    });
}

function useDebounced(value: string): string {
    const [settled, setSettled] = useState(value);
    useEffect(() => {
        const timer = window.setTimeout(() => setSettled(value), DEBOUNCE_MS);
        return () => window.clearTimeout(timer);
    }, [value]);
    return settled;
}

interface Answer<T> {
    readonly key: string;
    readonly listed: Listed<T>;
}

// Arc matches the words itself, so every settled query is one request for the first page.
export function useArcTasks(typed: string, enabled: boolean): Listed<ArcTaskSummary> {
    const query = useDebounced(typed.trim());
    const [answer, setAnswer] = useState<Answer<ArcTaskSummary>>();
    const serial = useRef(0);
    useEffect(() => {
        const id = ++serial.current;
        if (!enabled) return;
        const bridge = bridgeOf();
        const land = (listed: Listed<ArcTaskSummary>) => { if (serial.current === id) setAnswer({ key: query, listed }); };
        if (bridge === undefined) { land({ items: [], pending: false, failure: "This window has no host bridge." }); return; }
        const options = query.length === 0 ? { limit: TASK_LIMIT } : { q: query, limit: TASK_LIMIT };
        bridge.arc("list_tasks", { options }).then(
            (reply) => land(reply.ok ? { items: reply.result.items, pending: false, failure: undefined } : { items: [], pending: false, failure: reply.message }),
            () => land({ items: [], pending: false, failure: "Arc did not answer." }),
        );
    }, [query, enabled]);
    if (!enabled) return NOTHING;
    if (answer === undefined || answer.key !== typed.trim()) return { items: answer?.listed.items ?? [], pending: true, failure: undefined };
    return answer.listed;
}

export const NOTES_SORTS: readonly (readonly [string, string])[] = [
    ["", "Best match"],
    ["titleAsc", "Name A to Z"],
    ["titleDesc", "Name Z to A"],
    ["modifiedDesc", "Recently modified"],
    ["modifiedAsc", "Oldest modified"],
    ["createdDesc", "Recently created"],
    ["createdAsc", "Oldest created"],
    ["sizeDesc", "Largest first"],
    ["sizeAsc", "Smallest first"],
];

export interface NotesSettings {
    readonly method: NotesSearchMethod;
    // "" is Best match: relevance with words typed, newest first without.
    readonly sort: string;
    readonly tag: string | undefined;
}

export interface NotesFound extends Listed<NotesSearchNote> {
    readonly indexing: boolean;
    readonly more: (() => void) | undefined;
}

interface NotesAnswer {
    readonly key: string;
    readonly notes: readonly NotesSearchNote[];
    readonly nextOffset: number | undefined;
    readonly indexing: boolean;
    readonly failure: string | undefined;
}

// Pages of 50 from the Notes discover route. Show more appends the next page; a new search starts over.
export function useNotesSearch(typed: string, settings: NotesSettings, enabled: boolean): NotesFound {
    const query = useDebounced(typed.trim());
    const sort = settings.sort !== "" ? settings.sort : query.length > 0 ? "relevance" : "modifiedDesc";
    const key = JSON.stringify([query, settings.method, sort, settings.tag ?? ""]);
    const [answer, setAnswer] = useState<NotesAnswer>();
    const [offset, setOffset] = useState(0);
    const serial = useRef(0);
    useEffect(() => { setOffset(0); }, [key]);
    useEffect(() => {
        const id = ++serial.current;
        if (!enabled) return;
        const bridge = bridgeOf();
        if (bridge === undefined) {
            setAnswer({ key, notes: [], nextOffset: undefined, indexing: false, failure: "This window has no host bridge." });
            return;
        }
        const request = { query, offset, method: settings.method, sort, ...(settings.tag === undefined ? {} : { tag: settings.tag }) };
        bridge.searchNotes(request).then((result) => {
            if (serial.current !== id) return;
            setAnswer((previous) => {
                if (!result.ok) return { key, notes: offset === 0 ? [] : previous?.notes ?? [], nextOffset: undefined, indexing: false, failure: result.reason };
                const before = offset > 0 && previous?.key === key ? previous.notes : [];
                return { key, notes: [...before, ...result.notes], nextOffset: result.nextOffset, indexing: result.indexing, failure: undefined };
            });
        }, () => {
            if (serial.current === id) setAnswer({ key, notes: [], nextOffset: undefined, indexing: false, failure: "Notes did not answer the search." });
        });
    }, [key, offset, enabled, query, settings.method, settings.tag, sort]);
    if (!enabled) return { ...NOTHING, indexing: false, more: undefined };
    const current = answer?.key === key ? answer : undefined;
    const pending = current === undefined || typed.trim() !== query;
    const next = current?.nextOffset;
    return {
        items: current?.notes ?? [],
        pending,
        failure: current?.failure,
        indexing: current?.indexing ?? false,
        more: next === undefined || pending ? undefined : () => setOffset(next),
    };
}
