import { pageOfTab, shownCenterTab } from "../layout/full-page.ts";
import type { PaneTab } from "../layout/model.ts";
import { openPageWithRoom, pageTabFor, type PageHost } from "../pagepane/open.ts";
import { pageFramePath } from "../pagepane/resolve-request.ts";
import { pageTabs } from "../pagepane/store.ts";
import { NOTES_PAGE_PATH } from "../../../../extensions/notes/desktop-placement.ts";
import type { ServedPage } from "../protocol/bridge.ts";
import { savedNoteIsOpen } from "../views/notes-return.ts";
import { libraryShown, type WorkbenchAction, type WorkbenchState } from "./state.ts";

// Whether the Notes tab shows a note. With no tab, or a tab that has not reported a place yet,
// the note Notes would restore decides.
export function isNoteOpen(tab: Pick<PaneTab, "id" | "item"> | undefined, target: Window): boolean {
    if (tab?.item !== undefined) return true;
    const place = tab === undefined ? undefined : pageTabs.place(tab.id);
    if (place === undefined) return savedNoteIsOpen(target);
    const query = new URL(place, "page://notes").searchParams;
    // A new note is open before its first save gives it an id.
    return query.has("note") || query.has("new");
}

// Where Notes is while a new note waits for its first save. Back and Forward do not return here.
export function isUnsavedNotePlace(place: string): boolean {
    return pageFramePath(place) === NOTES_PAGE_PATH && new URL(place, "page://notes").searchParams.has("new");
}

// Notes takes the main area for itself, and the whole window when no note is open.
export function openNotesPage(host: PageHost, page: ServedPage): void {
    openPageWithRoom(host, page, !isNoteOpen(pageTabFor(host.layout, page.path), window));
}

// Back or Forward into Notes with no note open gives it the window, as its sidebar row does.
export function notesRoomAfterStep(action: WorkbenchAction, propose: () => WorkbenchState, target: Window): WorkbenchAction | undefined {
    if (action.type !== "router" || (action.action.type !== "back" && action.action.type !== "forward")) return undefined;
    const after = propose();
    const tab = shownCenterTab(after.layout);
    if (libraryShown(after) || tab === undefined || pageOfTab(tab) !== "notes" || isNoteOpen(tab, target)) return undefined;
    return { type: "layout", action: { type: "openWithRoom", container: tab.container, tab: tab.id, hideSidebar: true } };
}
