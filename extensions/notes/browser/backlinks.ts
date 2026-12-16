import { checkReveal, NotesApi, type NoteReveal } from "./api.ts";
import type { Backlink, BacklinkCursor, BacklinkPage } from "../types.ts";

export const BACKLINK_PAGE_SIZE = 20;

export type OpenBacklink = (id: string, newTab: boolean, reveal: NoteReveal | null) => void;

// Holds only the rows of an expanded section. Collapsing, or closing the note, releases them.
export class Backlinks {
    readonly element = document.createElement("section");
    private readonly toggle = document.createElement("button");
    private readonly list = document.createElement("ul");
    private readonly more = document.createElement("button");
    private cursor: BacklinkCursor | null = null;
    private expanded = false;
    private disposed = false;

    constructor(
        private readonly api: NotesApi,
        private readonly id: string,
        private readonly open: OpenBacklink,
        private readonly onError: (error: unknown) => void,
    ) {
        this.element.className = "notes-backlinks";
        this.element.hidden = true;
        this.toggle.type = "button";
        this.toggle.className = "notes-backlinks-toggle";
        this.toggle.setAttribute("aria-expanded", "false");
        this.toggle.addEventListener("click", () => void this.setExpanded(!this.expanded).catch(onError));
        this.more.type = "button";
        this.more.className = "notes-backlinks-more";
        this.more.textContent = "Show more";
        this.more.hidden = true;
        this.more.addEventListener("click", () => void this.appendPage().catch(onError));
        this.list.hidden = true;
        this.element.append(this.toggle, this.list, this.more);
        window.addEventListener("focus", this.stale);
        document.addEventListener("visibilitychange", this.stale);
    }

    // Reads the list again when the window returns, so links added or renamed elsewhere show up.
    private readonly stale = (): void => {
        if (document.visibilityState === "hidden") return;
        void this.refresh().catch(this.onError);
    };

    // Re-reads the count, and the first page when the section is open.
    async refresh(): Promise<void> {
        if (this.disposed) return;
        if (!this.expanded) return this.count();
        const page = await this.api.backlinks(this.id, null, BACKLINK_PAGE_SIZE);
        if (this.disposed || !this.expanded) return;
        this.showCount(page);
        this.list.replaceChildren();
        this.render(page);
    }

    // Reads the count only, so a note with no linking notes shows nothing.
    async count(): Promise<void> {
        const page = await this.api.backlinks(this.id, null, 1);
        if (this.disposed) return;
        this.showCount(page);
    }

    dispose(): void {
        this.disposed = true;
        window.removeEventListener("focus", this.stale);
        document.removeEventListener("visibilitychange", this.stale);
        this.release();
        this.element.remove();
    }

    private showCount(page: BacklinkPage): void {
        const total = page.total ?? 0;
        this.toggle.textContent = `Linked from ${total}`;
        this.element.hidden = total === 0;
    }

    private async setExpanded(expanded: boolean): Promise<void> {
        this.expanded = expanded;
        this.toggle.setAttribute("aria-expanded", String(expanded));
        this.list.hidden = !expanded;
        if (!expanded) {
            this.release();
            return;
        }
        await this.refresh();
    }

    private async appendPage(): Promise<void> {
        if (this.cursor === null) return;
        const page = await this.api.backlinks(this.id, this.cursor, BACKLINK_PAGE_SIZE);
        if (this.disposed || !this.expanded) return;
        this.render(page);
    }

    private render(page: BacklinkPage): void {
        for (const link of page.backlinks) this.list.append(this.row(link));
        this.cursor = page.next_cursor;
        this.more.hidden = this.cursor === null;
    }

    private row(link: Backlink): HTMLLIElement {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "notes-backlink";
        const title = document.createElement("span");
        title.className = "notes-backlink-title";
        title.textContent = link.title;
        const text = document.createElement("span");
        text.className = "notes-backlink-text";
        text.textContent = link.text;
        button.append(title, text);
        if (link.links > 1) {
            const links = document.createElement("span");
            links.className = "notes-backlink-links";
            links.textContent = `${link.links} links`;
            button.append(links);
        }
        button.addEventListener("click", (event) => {
            this.open(link.id, event.metaKey || event.ctrlKey, checkReveal(link.block_id, null));
        });
        item.append(button);
        return item;
    }

    private release(): void {
        this.list.replaceChildren();
        this.more.hidden = true;
        this.cursor = null;
    }
}
