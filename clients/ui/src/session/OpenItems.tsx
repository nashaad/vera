import { useEffect, useState } from "react";

import type { OpenTarget } from "../../../../src/open-target.ts";
import { NOTES_PAGE, useSearchOpen } from "../overlays/search-open.ts";
import { closeOverlayForItem } from "../overlays/store.ts";
import { showToast } from "../overlays/toasts.ts";
import type { LayoutState } from "../layout/model.ts";
import { useRouter, type Router } from "../pages/router.tsx";
import { sessionPlace } from "../pages/routes.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import type { DesktopEvent } from "../protocol/bridge.ts";
import { closeSessionSheet } from "./sessionSheets.ts";

type OpenRequest = Extract<DesktopEvent, { readonly type: "open_item" }>;

const NOTE_TYPE = "notes.note";

// Opens an item the shell was asked to show, such as `vera open <id>`. Draws nothing.
export function OpenItems(): null {
    const { navigate, getWorkbench, dropItem } = useRouter();
    const openNote = useSearchOpen();
    const { pageServer } = usePageLinks();
    const [pending, setPending] = useState<OpenRequest | undefined>();
    useEffect(() => {
        const stop = window.veraDesktop?.onEvent((event) => {
            if (event.type === "open_item") {
                closeOverlayForItem();
                // A chat's sheet acts on the chat in view, which is about to change.
                closeSessionSheet();
                setPending(event);
            }
            if (event.type === "open_item_failed") showToast(event.message, "danger");
        });
        window.veraDesktop?.openItemsReady();
        return stop;
    }, []);
    useEffect(() => {
        if (pending === undefined) return;
        if (pending.target.kind !== "note") {
            setPending(undefined);
            openNonNote(pending, navigate);
            return;
        }
        const area = noteTabArea(getWorkbench().layout, pending.target.id);
        if (area !== undefined) {
            setPending(undefined);
            dropItem({ type: NOTE_TYPE, id: pending.target.id }, area);
            return;
        }
        if (pageServer === undefined) return;
        setPending(undefined);
        if (!pageServer.pages.some((page) => page.path === NOTES_PAGE)) {
            showToast("Notes is not turned on.", "danger");
            return;
        }
        openNote({ kind: "note", id: pending.target.id }, pending.title);
    }, [pending, pageServer, navigate, getWorkbench, dropItem, openNote]);
    return null;
}

function openNonNote(request: OpenRequest, navigate: Router["navigate"]): void {
    if (request.target.kind === "task") {
        navigate({ kind: "arcTask", taskId: request.target.id });
        return;
    }
    navigate({
        kind: "session",
        agentId: request.target.id,
        title: request.title,
        ...sessionPlace(request.workspace ?? "", request.chat === true),
    });
}

function noteTabArea(layout: LayoutState, id: string): "center" | "rightPane" | undefined {
    for (const area of ["center", "rightPane"] as const) {
        if (layout.panes[area].tabs.some((tab) => tab.item?.type === NOTE_TYPE && tab.item.id === id)) return area;
    }
    return undefined;
}
