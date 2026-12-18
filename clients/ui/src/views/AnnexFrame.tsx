import { useLayoutEffect, useRef } from "react";

import {
    NOTES_PAGE_PATH, NOTES_PLACEMENT_CHANNEL, NOTES_SHOWN_CHANNEL,
    type NotesPlacementMessage, type NotesShownMessage,
} from "../../../../extensions/notes/desktop-placement.ts";
import { DISCOVER_PAGE_PATH } from "../../../../extensions/discover/placement.ts";
import { DiscoverFrame } from "./DiscoverFrame.tsx";
import type { AnnexPagesAnswer } from "../protocol/bridge.ts";
import { recordRecent, RECENT_TITLE_LIMIT } from "../browser/recents.ts";
import { useAnnexPaneContext } from "./useAnnexPaneContext.ts";
import { useAnnexFileSave } from "./useAnnexFileSave.ts";
import { useAnnexTheme } from "./useAnnexTheme.ts";
import { listenForNotesSelection } from "./notes-return.ts";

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
    readonly center?: boolean;
}

export function AnnexFrame(props: AnnexFrameProps) {
    return props.path === DISCOVER_PAGE_PATH ? <DiscoverFrame {...props} /> : <RegularAnnexFrame {...props} />;
}

function RegularAnnexFrame({ annex, entry, title, round, path, visible, eligible, suspended = false, center = false }: AnnexFrameProps) {
    const ref = useRef<HTMLIFrameElement>(null);
    const context = useAnnexPaneContext(ref, annex.url, path, entry, visible, eligible, round, annex, center);
    const save = useAnnexFileSave(ref, annex.url, path, entry, context.name, visible, round);
    const theme = useAnnexTheme(ref, annex.url, entry, visible, round);
    const placement = useRef(center);
    placement.current = center;
    useLayoutEffect(() => {
        if (path !== NOTES_PAGE_PATH || ref.current === null || window.veraDesktop === undefined) return;
        return listenForNotesSelection(window, ref.current, context.name, new URL(annex.url).origin, () => placement.current);
    }, [annex.url, path, entry, round, context.name]);
    useLayoutEffect(() => {
        if (path !== NOTES_PAGE_PATH) return;
        const message: NotesPlacementMessage = { channel: NOTES_PLACEMENT_CHANNEL, frame: context.name, center };
        ref.current?.contentWindow?.postMessage(message, new URL(annex.url).origin);
    }, [annex.url, path, context.name, center]);
    const wasVisible = useRef(visible);
    useLayoutEffect(() => {
        const shownAgain = visible && !wasVisible.current;
        wasVisible.current = visible;
        if (!shownAgain || path !== NOTES_PAGE_PATH) return;
        const message: NotesShownMessage = { channel: NOTES_SHOWN_CHANNEL, frame: context.name };
        ref.current?.contentWindow?.postMessage(message, new URL(annex.url).origin);
    }, [annex.url, path, context.name, visible]);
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
