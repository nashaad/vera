import { useLayoutEffect, useRef } from "react";

import {
    NOTES_PAGE_PATH, NOTES_PLACEMENT_CHANNEL, NOTES_SHOWN_CHANNEL,
    type NotesPlacementMessage, type NotesShownMessage,
} from "../../../../extensions/notes/desktop-placement.ts";
import { DISCOVER_PAGE_PATH } from "../../../../extensions/discover/placement.ts";
import { DiscoverFrame } from "./DiscoverFrame.tsx";
import type { ServedPagesAnswer } from "../protocol/bridge.ts";
import { recordRecent, RECENT_TITLE_LIMIT } from "../browser/recents.ts";
import { usePageServerPaneContext } from "./usePageServerPaneContext.ts";
import { usePageServerFileSave } from "./usePageServerFileSave.ts";
import { usePageServerTheme } from "./usePageServerTheme.ts";
import { usePublishTabTitle } from "../workbench/tab-context.tsx";
import { listenForNotesSelection } from "./notes-return.ts";

interface PageServerFrameProps {
    readonly pageServer: ServedPagesAnswer;
    // An page server path, with any query, such as /x/<extension>/<page>?id=1.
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

export function PageServerFrame(props: PageServerFrameProps) {
    return props.path === DISCOVER_PAGE_PATH ? <DiscoverFrame {...props} /> : <RegularPageServerFrame {...props} />;
}

function RegularPageServerFrame({ pageServer, entry, title, round, path, visible, eligible, suspended = false, center = false }: PageServerFrameProps) {
    const ref = useRef<HTMLIFrameElement>(null);
    const context = usePageServerPaneContext(ref, pageServer.url, path, entry, visible, eligible, round, pageServer, center);
    usePublishTabTitle(context.title);
    const save = usePageServerFileSave(ref, pageServer.url, path, entry, context.name, visible, round);
    const theme = usePageServerTheme(ref, pageServer.url, entry, visible, round);
    const placement = useRef(center);
    placement.current = center;
    useLayoutEffect(() => {
        if (path !== NOTES_PAGE_PATH || ref.current === null || window.veraDesktop === undefined) return;
        return listenForNotesSelection(window, ref.current, context.name, new URL(pageServer.url).origin, () => placement.current);
    }, [pageServer.url, path, entry, round, context.name]);
    useLayoutEffect(() => {
        if (path !== NOTES_PAGE_PATH) return;
        const message: NotesPlacementMessage = { channel: NOTES_PLACEMENT_CHANNEL, frame: context.name, center };
        ref.current?.contentWindow?.postMessage(message, new URL(pageServer.url).origin);
    }, [pageServer.url, path, context.name, center]);
    const wasVisible = useRef(visible);
    useLayoutEffect(() => {
        const shownAgain = visible && !wasVisible.current;
        wasVisible.current = visible;
        if (!shownAgain || path !== NOTES_PAGE_PATH) return;
        const message: NotesShownMessage = { channel: NOTES_SHOWN_CHANNEL, frame: context.name };
        ref.current?.contentWindow?.postMessage(message, new URL(pageServer.url).origin);
    }, [pageServer.url, path, context.name, visible]);
    return (
        <iframe
            key={`${pageServer.url}${entry}:${round}`}
            ref={ref}
            name={context.name}
            className="browser-frame"
            data-page-server-theme-pending=""
            title={title}
            hidden={suspended}
            inert={suspended}
            src={`${pageServer.url}${entry.slice(1)}`}
            onLoad={() => {
                recordRecent({ kind: "page", target: entry, title: title.slice(0, RECENT_TITLE_LIMIT) });
                save.loaded();
                context.loaded();
                theme.loaded();
            }}
            sandbox="allow-scripts allow-same-origin allow-forms"
            allow="clipboard-write"
        />
    );
}
