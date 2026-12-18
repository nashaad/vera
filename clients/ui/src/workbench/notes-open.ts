import type { ResolvedTab } from "../layout/resolve.ts";
import { pageTabs } from "../pagepane/store.ts";
import { savedNoteIsOpen } from "../views/notes-return.ts";

// Whether the Notes tab shows a note. With no tab, or a tab that has not reported a place yet,
// the note Notes would restore decides.
export function isNoteOpen(tab: ResolvedTab | undefined, target: Window): boolean {
    if (tab?.item !== undefined) return true;
    const place = tab === undefined ? undefined : pageTabs.place(tab.id);
    if (place === undefined) return savedNoteIsOpen(target);
    return new URL(place, "page://notes").searchParams.has("note");
}
