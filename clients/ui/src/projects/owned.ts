import { useEffect, useRef, useState } from "react";

import { MAX_OWNED_LOOKUP_IDS, parseCoordinatorSessions, parseOwnedSessions, type ProjectSummary } from "../protocol/projects.ts";
import { MAX_PROJECTS } from "./store.ts";

// Rows past this many are never asked about, so a very long session list costs at most 10 requests.
export const MAX_OWNED_LOOKUP_ROWS = 1_000;
// A chunk the host failed to answer is not asked again for this long, unless the projects change.
export const OWNED_RETRY_MS = 30_000;

const NONE: ReadonlySet<string> = new Set();

interface Answers {
    stamp: string;
    // Bumped when the projects change; answers still in flight from before are discarded.
    epoch: number;
    // Every id the host or a loaded project has answered for. A stale answer stays published until its re-ask returns.
    answered: Set<string>;
    // Ids answered since the last change, which are not asked again.
    fresh: Set<string>;
    flight: Set<string>;
    failed: Map<string, number>;
    owned: Set<string>;
    coordinators: Set<string>;
}

export interface OwnedSessionSets {
    readonly owned: ReadonlySet<string>;
    readonly coordinators: ReadonlySet<string>;
}

const NOTHING: OwnedSessionSets = { owned: NONE, coordinators: NONE };

function sameIds(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
    return left.size === right.size && [...right].every((id) => left.has(id));
}

export interface OwnedLookup {
    readonly active: boolean;
    // Ids of the loaded session rows to classify.
    readonly rowIds: readonly string[];
    // Ids the loaded project pages already name; they are never asked about.
    readonly known: ReadonlySet<string>;
    // Coordinator ids the loaded project pages name; they are never asked about either.
    readonly knownCoordinators: ReadonlySet<string>;
    // From ownershipStamp. A different stamp means a session may have joined or left a project.
    readonly stamp: string;
}

// A session joins or leaves a project only through a change that sets that project's updated_at to the
// current time, which makes it the newest project and keeps it on the first loaded page. The stamp is the
// newest updated_at plus the counts of the projects sharing it, so a reload that returns the same projects,
// Show more, and releasing the extra pages leave it alone.
export function ownershipStamp(projects: readonly ProjectSummary[]): string {
    let newest = 0;
    for (const project of projects) newest = Math.max(newest, project.updated_at);
    const atNewest = projects
        .filter((project) => project.updated_at === newest)
        .map((project) => `${project.id}:${project.session_count}:${project.coordinator_count}`)
        .sort();
    return `${newest}|${atNewest.join(",")}`;
}

// `owned` holds the ids among the loaded rows that belong to one of the MAX_PROJECTS most recently
// updated projects, which the Projects page can list. A project past the loaded pages is reached with Show more.
// `coordinators` holds the loaded rows that coordinate any project.
// Answers are kept per session id across reloads. A change in the stamp marks them stale: they stay
// published, so a session never flashes into the flat list, and each is asked again.
export function useOwnedSessions({ active, rowIds, known, knownCoordinators, stamp }: OwnedLookup): OwnedSessionSets {
    const [sets, setSets] = useState<OwnedSessionSets>(NOTHING);
    const [retry, setRetry] = useState(0);
    const answers = useRef<Answers>({
        stamp,
        epoch: 0,
        answered: new Set(),
        fresh: new Set(),
        flight: new Set(),
        failed: new Map(),
        owned: new Set(),
        coordinators: new Set(),
    });
    useEffect(() => {
        const state = answers.current;
        if (state.stamp !== stamp) {
            state.stamp = stamp;
            state.epoch += 1;
            state.fresh.clear();
            state.flight.clear();
            state.failed.clear();
        }
        const present = new Set(rowIds);
        // An answer only matters while its row is loaded.
        for (const id of [...state.answered]) {
            if (present.has(id)) continue;
            state.answered.delete(id);
            state.fresh.delete(id);
            state.owned.delete(id);
            state.coordinators.delete(id);
        }
        for (const id of [...state.failed.keys()]) if (!present.has(id)) state.failed.delete(id);
        // A loaded project's own list is an answer, so collapsing the loaded pages does not unhide its sessions.
        for (const id of rowIds) {
            const coordinator = knownCoordinators.has(id);
            if (!known.has(id) && !coordinator) continue;
            state.answered.add(id);
            state.fresh.add(id);
            if (known.has(id)) state.owned.add(id);
            if (coordinator) state.coordinators.add(id);
        }
        const publish = (): void => {
            setSets((previous) => (
                sameIds(previous.owned, state.owned) && sameIds(previous.coordinators, state.coordinators)
                    ? previous
                    : { owned: new Set(state.owned), coordinators: new Set(state.coordinators) }
            ));
        };
        publish();
        const bridge = active ? window.veraDesktop?.projects : undefined;
        if (bridge === undefined) return;
        const now = Date.now();
        let wait = Infinity;
        const pending: string[] = [];
        for (const id of rowIds.slice(0, MAX_OWNED_LOOKUP_ROWS)) {
            if (state.fresh.has(id) || state.flight.has(id)) continue;
            const failedAt = state.failed.get(id);
            if (failedAt !== undefined && now - failedAt < OWNED_RETRY_MS) {
                wait = Math.min(wait, OWNED_RETRY_MS - (now - failedAt));
                continue;
            }
            pending.push(id);
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        if (wait !== Infinity) timer = setTimeout(() => setRetry((count) => count + 1), wait);
        if (pending.length > 0) {
            const epoch = state.epoch;
            for (const id of pending) state.flight.add(id);
            void (async () => {
                let failedAny = false;
                for (let start = 0; start < pending.length; start += MAX_OWNED_LOOKUP_IDS) {
                    const chunk = pending.slice(start, start + MAX_OWNED_LOOKUP_IDS);
                    let found: readonly string[] | undefined;
                    let coordinators: readonly string[] | undefined;
                    try {
                        const result = await bridge("owned-sessions", { session_ids: chunk, within: MAX_PROJECTS });
                        if (result.ok) {
                            found = parseOwnedSessions(result.value, chunk);
                            coordinators = parseCoordinatorSessions(result.value, chunk);
                        }
                    } catch {
                        found = undefined;
                    }
                    if (state.epoch !== epoch) return;
                    const failedAt = Date.now();
                    for (const id of chunk) {
                        state.flight.delete(id);
                        // A failed chunk stays visible and waits out OWNED_RETRY_MS before it is asked again.
                        if (found === undefined || coordinators === undefined) state.failed.set(id, failedAt);
                    }
                    if (found === undefined || coordinators === undefined) {
                        failedAny = true;
                        continue;
                    }
                    for (const id of chunk) {
                        state.answered.add(id);
                        state.fresh.add(id);
                        state.owned.delete(id);
                        state.coordinators.delete(id);
                    }
                    for (const id of found) state.owned.add(id);
                    for (const id of coordinators) state.coordinators.add(id);
                    publish();
                }
                // Runs the effect once more so it schedules the retry for when the wait ends.
                if (failedAny) setRetry((count) => count + 1);
            })();
        }
        return () => {
            if (timer !== undefined) clearTimeout(timer);
        };
    }, [active, rowIds, known, knownCoordinators, stamp, retry]);
    return active ? sets : NOTHING;
}
