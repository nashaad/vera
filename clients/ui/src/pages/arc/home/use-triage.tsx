import { useState, type ReactNode } from "react";

import type { UnratedTask } from "../../../../../../packages/arc/src/health/report-types.ts";
import type { RateableProposal } from "./home-lists.ts";
import type { PriorityCounts } from "./section-props.ts";
import { TriageDialog, type Rating } from "./TriageDialog.tsx";
import type { HomeWrites } from "./use-home-writes.ts";
import { WriteNotice } from "./WriteNotice.tsx";

export type TriageOpener = "summary" | "priorities";

export interface TriageOptions {
    readonly unrated: readonly UnratedTask[];
    readonly priorityCounts: PriorityCounts | null;
    readonly proposals: readonly RateableProposal[];
    readonly writes: HomeWrites;
}

export interface Triage {
    readonly dialog: ReactNode;
    open(opener: TriageOpener): void;
    // The result shows beside the button that opened the dialog.
    noticeFor(opener: TriageOpener): ReactNode;
}

export function useTriage({ unrated, priorityCounts, proposals, writes }: TriageOptions): Triage {
    const [opener, setOpener] = useState<TriageOpener>("summary");
    const [showing, setShowing] = useState(false);
    const open = (from: TriageOpener) => {
        setOpener(from);
        setShowing(true);
    };
    const apply = (ratings: readonly Rating[]) => {
        setShowing(false);
        void writes.ratePriorities("priorities", ratings);
    };
    const dialog = showing ? <TriageDialog unrated={unrated} total={priorityCounts?.get(0) ?? 0} proposals={proposals}
        disabled={writes.busy} cancel={() => setShowing(false)} apply={apply} /> : null;
    return {
        dialog,
        open,
        noticeFor: (place) => (place === opener ? <WriteNotice place="priorities" writes={writes} /> : null),
    };
}
