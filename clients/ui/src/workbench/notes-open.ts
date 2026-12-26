import { pageFramePath } from "../pagepane/resolve-request.ts";
import { NOTES_PAGE_PATH } from "../../../../extensions/notes/desktop-placement.ts";

// Where Notes is while a new note waits for its first save. Back and Forward do not return here.
export function isUnsavedNotePlace(place: string): boolean {
    return pageFramePath(place) === NOTES_PAGE_PATH && new URL(place, "page://notes").searchParams.has("new");
}
