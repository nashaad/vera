import { useRef } from "react";

import type { AnnexPagesAnswer } from "../protocol/bridge.ts";
import { recordRecent, RECENT_TITLE_LIMIT } from "../browser/recents.ts";
import { useAnnexPaneContext } from "./useAnnexPaneContext.ts";
import { useAnnexFileSave } from "./useAnnexFileSave.ts";
import { useAnnexTheme } from "./useAnnexTheme.ts";

interface AnnexFrameProps {
    readonly annex: AnnexPagesAnswer;
    // An annex path, with any query, such as /x/<extension>/<page>?id=1.
    readonly entry: string;
    readonly title: string;
    // Changes when the frame should load again.
    readonly round: number;
    readonly path: string;
    readonly visible: boolean;
    readonly eligible: boolean;
    readonly suspended?: boolean;
}

export function AnnexFrame({ annex, entry, title, round, path, visible, eligible, suspended = false }: AnnexFrameProps) {
    const ref = useRef<HTMLIFrameElement>(null);
    const context = useAnnexPaneContext(ref, annex.url, path, entry, visible, eligible, round, annex);
    const save = useAnnexFileSave(ref, annex.url, path, entry, context.name, visible, round);
    const theme = useAnnexTheme(ref, annex.url, entry, visible, round);
    return (
        <iframe
            key={`${annex.url}${entry}:${round}`}
            ref={ref}
            name={context.name}
            className="browser-frame"
            data-annex-theme-pending=""
            title={title}
            hidden={suspended}
            inert={suspended}
            src={`${annex.url}${entry.slice(1)}`}
            onLoad={() => {
                recordRecent({ kind: "annex", target: entry, title: title.slice(0, RECENT_TITLE_LIMIT) });
                save.loaded();
                context.loaded();
                theme.loaded();
            }}
            sandbox="allow-scripts allow-same-origin allow-forms"
            allow="clipboard-write"
        />
    );
}
