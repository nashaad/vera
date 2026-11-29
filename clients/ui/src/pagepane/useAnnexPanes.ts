import { useEffect, useRef, useState } from "react";

import type { AnnexPagesAnswer, AnnexPagesResult } from "../protocol/bridge.ts";
import type { PaneKind } from "../registry/core.ts";
import type { ReadyFacts } from "../state/connection.ts";
import { pageKinds, sameKinds } from "./kinds.ts";

// The annex starts a moment after the host does, so a read that fails is tried again a few times.
const RETRY_DELAYS_MS: readonly number[] = [500, 1_500, 4_000];

export function readAnnexPagesWithRetry(
    read: () => Promise<AnnexPagesResult>,
    publish: (result: AnnexPagesResult) => void,
    delays: readonly number[] = RETRY_DELAYS_MS,
): () => void {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attemptRead = (attempt: number): void => {
        const finish = (result: AnnexPagesResult): void => {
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

// Reads the pages the host's annex serves when the window attaches to a host, and the pane kinds the
// extension pages among them ask for. The kinds array changes only when the set of kinds does.
export function useAnnexPanes(ready: ReadyFacts | undefined): {
    readonly annex: AnnexPagesAnswer | undefined;
    readonly annexFailure: string | undefined;
    readonly kinds: readonly PaneKind[];
} {
    const [read, setRead] = useState<{ readonly ready: ReadyFacts; readonly result: AnnexPagesResult } | undefined>(undefined);
    const result = read !== undefined && read.ready === ready ? read.result : undefined;
    const annex = result?.ok === true ? result : undefined;
    const annexFailure = result?.ok === false ? result.reason : undefined;
    const kinds = useRef<readonly PaneKind[]>([]);

    useEffect(() => {
        const bridge = window.veraDesktop;
        if (ready === undefined || bridge === undefined) return;
        return readAnnexPagesWithRetry(
            () => bridge.readAnnexPages(),
            (result) => setRead({ ready, result }),
        );
    }, [ready]);

    const next = pageKinds(annex?.pages ?? []);
    if (!sameKinds(kinds.current, next)) kinds.current = next;
    return { annex, annexFailure, kinds: kinds.current };
}
