import type { NotesApi } from "./api.ts";
import { text } from "./discovery-dom.ts";
import { connectionError, PAGE_SIZE, ROOT_TITLE, type Pin } from "./discovery-types.ts";
import { relativeDate } from "./relative-date.ts";

export interface NotesHomeEvents {
    open(id: string): void;
    openPin(pin: Pin): void;
    unpin(pin: Pin): void;
    create(): void;
    error(error: unknown): void;
}

const RECENT = 10;
const PIN_KINDS: Record<Pin["kind"], string> = { note: "", folder: "Folder", search: "Saved search" };

// Shown in the editor column while no note is open: pinned items as cards, then recently edited notes.
export class NotesHome {
    readonly element = document.createElement("div");
    private ticket = 0;
    private refocus: number | undefined;

    constructor(private readonly api: NotesApi, private readonly events: NotesHomeEvents) {
        this.element.className = "notes-home";
    }

    async render(): Promise<void> {
        const version = ++this.ticket;
        let pins: Pin[];
        let recent: Awaited<ReturnType<NotesApi["discover"]>>["notes"];
        try {
            [pins, { notes: recent }] = await Promise.all([
                this.api.library<Pin[]>("pins", { offset: 0 }),
                this.api.discover("", 0, { sort: "modifiedDesc", descendants: true, paths: true }),
            ]);
        } catch (error) {
            if (version === this.ticket) this.events.error(connectionError(error));
            return;
        }
        if (version !== this.ticket || !this.element.isConnected) return;
        const create = document.createElement("button");
        create.type = "button";
        create.className = "notes-home-new";
        create.textContent = "New note";
        create.addEventListener("click", () => this.events.create());
        const parts: HTMLElement[] = [create];
        if (pins.length) parts.push(text("h2", "Pinned", "notes-home-label"), this.cards(pins));
        if (recent.length) {
            const list = document.createElement("div");
            list.className = "notes-home-recent";
            const now = Date.now();
            for (const note of recent.slice(0, RECENT)) {
                const row = document.createElement("button");
                row.type = "button";
                row.className = "notes-home-row";
                row.append(text("span", note.title, "notes-home-title"), text("span", note.path ?? ROOT_TITLE, "notes-home-path"), text("span", relativeDate(note.updatedAt, now), "notes-home-date"));
                row.addEventListener("click", () => this.events.open(note.id));
                list.append(row);
            }
            parts.push(text("h2", "Recent", "notes-home-label"), list);
        }
        if (parts.length === 1) parts.push(text("p", "Select a note or create one.", "notes-empty"));
        this.element.replaceChildren(...parts);
        this.restoreFocus();
    }

    private restoreFocus(): void {
        const at = this.refocus;
        this.refocus = undefined;
        if (at === undefined) return;
        const cards = this.element.querySelectorAll<HTMLButtonElement>(".notes-home-open");
        (cards[Math.min(at, cards.length - 1)] ?? this.element.querySelector<HTMLButtonElement>(".notes-home-row"))?.focus();
    }

    stop(): void {
        this.ticket++;
    }

    private cards(pins: readonly Pin[]): HTMLElement {
        const grid = document.createElement("div");
        grid.className = "notes-home-cards";
        for (const [index, pin] of pins.slice(0, PAGE_SIZE).entries()) {
            const card = document.createElement("div");
            card.className = "notes-home-card";
            const open = document.createElement("button");
            open.type = "button";
            open.className = "notes-home-open";
            open.append(text("span", pin.title, "notes-home-title"), text("span", pin.snippet.replace(/\s+/g, " ").trim() || PIN_KINDS[pin.kind], "notes-home-snippet"));
            open.addEventListener("click", () => this.events.openPin(pin));
            const unpin = document.createElement("button");
            unpin.type = "button";
            unpin.className = "notes-home-unpin";
            unpin.textContent = "✕";
            unpin.title = "Unpin";
            unpin.setAttribute("aria-label", `Unpin ${pin.title}`);
            unpin.addEventListener("click", () => {
                if (document.activeElement === unpin) this.refocus = index;
                this.events.unpin(pin);
            });
            card.append(open, unpin);
            grid.append(card);
        }
        return grid;
    }
}
