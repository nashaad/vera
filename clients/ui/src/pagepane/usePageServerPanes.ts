import { useEffect, useRef, useState } from "react";

import type { ServedPagesAnswer, ServedPagesResult } from "../protocol/bridge.ts";
import type { PaneKind } from "../registry/core.ts";
import type { ReadyFacts } from "../state/connection.ts";
import { pageKinds, sameKinds } from "./kinds.ts";

// The page server starts a moment after the host does, so a read that fails is tried again a few times.
const RETRY_DELAYS_MS: readonly number[] = [500, 1_500, 4_000];

export function readServedPagesWithRetry(
    read: () => Promise<ServedPagesResult>,
    publish: (result: ServedPagesResult) => void,
    delays: readonly number[] = RETRY_DELAYS_MS,
): () => void {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attemptRead = (attempt: number): void => {
        const finish = (result: ServedPagesResult): void => {
            if (!live) return;
            const delay = delays[attempt];
            if (result.ok || delay === undefined) publish(result);
            else timer = setTimeout(() => attemptRead(attempt + 1), delay);
        };
        read().then(finish, (error: unknown) => finish({
            ok: false,
            reason: error instanceof Error && error.message ? error.message : "The host did not answer.",
        }));
    };
    attemptRead(0);
    return () => {
        live = false;
        clearTimeout(timer);
    };
}

// Reads the pages the host's page server serves when the window attaches to a host, and the pane kinds the
// extension pages among them ask for. The kinds array changes only when the set of kinds does.
export function samePageServerHome(left: { readonly ready: ReadyFacts; readonly pageServer: ServedPagesAnswer }, right: { readonly ready: ReadyFacts; readonly pageServer: ServedPagesAnswer }): boolean {
    try {
        const first = new URL(left.pageServer.url);
        const second = new URL(right.pageServer.url);
        return left.ready.home !== "" && left.ready.home === right.ready.home
            && first.protocol === "http:" && first.origin === second.origin;
    } catch {
        return false;
    }
}

export function usePageServerPanes(ready: ReadyFacts | undefined): {
    readonly pageServer: ServedPagesAnswer | undefined;
    readonly pageServerFailure: string | undefined;
    readonly kinds: readonly PaneKind[];
    readonly suspended: boolean;
    readonly generation: number;
} {
    const [read, setRead] = useState<{ readonly ready: ReadyFacts; readonly pageServer: ServedPagesAnswer; readonly generation: number } | undefined>(undefined);
    const [failure, setFailure] = useState<{ readonly ready: ReadyFacts; readonly reason: string } | undefined>(undefined);
    const pageServer = read?.pageServer;
    const suspended = read !== undefined && read.ready !== ready;
    const pageServerFailure = failure !== undefined && failure.ready === ready && read?.ready !== ready ? failure.reason : undefined;
    const kinds = useRef<readonly PaneKind[]>([]);

    useEffect(() => {
        const bridge = window.veraDesktop;
        if (ready === undefined || bridge === undefined) return;
        return readServedPagesWithRetry(
            () => bridge.readServedPages(),
            (result) => {
                if (!result.ok) {
                    setFailure({ ready, reason: result.reason });
                    return;
                }
                setRead((previous) => ({
                    ready,
                    pageServer: result,
                    generation: previous === undefined ? 0 : previous.generation + (samePageServerHome(previous, { ready, pageServer: result }) ? 0 : 1),
                }));
            },
        );
    }, [ready]);

    const next = pageKinds(pageServer?.pages ?? []);
    if (!sameKinds(kinds.current, next)) kinds.current = next;
    return { pageServer, pageServerFailure, kinds: kinds.current, suspended, generation: read?.generation ?? 0 };
}
