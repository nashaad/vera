import type { DiscoveryNote } from "../types.ts";
import { marked, text } from "./discovery-dom.ts";
import { ROOT_TITLE } from "./discovery-types.ts";

export interface SearchResultsEvents {
    select(note: DiscoveryNote): void;
    open(note: DiscoveryNote): void;
}

const DAY = 86_400_000;

export class SearchResults {
    readonly element = document.createElement("div");
    private notes: readonly DiscoveryNote[] = [];
    private index = -1;

    constructor(private readonly events: SearchResultsEvents) {
        this.element.className = "notes-palette-results";
        this.element.id = "notes-palette-results";
        this.element.setAttribute("role", "listbox");
        this.element.setAttribute("aria-label", "Matching notes");
    }

    get selected(): DiscoveryNote | undefined {
        return this.notes[this.index];
    }

    // Groups by last change only when the notes arrive newest first.
    render(notes: readonly DiscoveryNote[], grouped: boolean, empty: string): void {
        this.notes = notes;
        this.element.replaceChildren();
        let group = "";
        const today = new Date().setHours(0, 0, 0, 0);
        notes.forEach((note, index) => {
            if (grouped) {
                const label = dayGroup(note.updatedAt, today);
                if (label !== group) {
                    group = label;
                    this.element.append(text("h3", label, "notes-palette-group"));
                }
            }
            this.element.append(this.row(note, index));
        });
        if (!notes.length) this.element.append(text("p", empty, "notes-empty"));
        this.index = -1;
        this.choose(notes.length ? 0 : -1);
    }

    message(content: string, alert = false): void {
        this.notes = [];
        this.index = -1;
        const notice = text("p", content, alert ? "notes-empty notes-error" : "notes-empty");
        if (alert) notice.setAttribute("role", "alert");
        this.element.replaceChildren(notice);
    }

    move(step: -1 | 1): void {
        if (!this.notes.length) return;
        this.choose(Math.min(this.notes.length - 1, Math.max(0, this.index + step)));
    }

    clear(): void {
        this.notes = [];
        this.index = -1;
        this.element.replaceChildren();
    }

    private choose(index: number): void {
        if (index === this.index) return;
        this.element.querySelector("[aria-selected=true]")?.setAttribute("aria-selected", "false");
        this.index = index;
        const note = this.notes[index];
        if (note === undefined) return;
        const row = this.element.querySelector<HTMLElement>(`#notes-palette-option-${index}`)!;
        row.setAttribute("aria-selected", "true");
        row.scrollIntoView?.({ block: "nearest" });
        this.events.select(note);
    }

    private row(note: DiscoveryNote, index: number): HTMLElement {
        const row = document.createElement("div");
        row.className = "notes-palette-row";
        row.id = `notes-palette-option-${index}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", "false");
        const title = text("span", note.title || "Untitled note", "notes-palette-title");
        row.append(title);
        row.append(text("span", note.path || ROOT_TITLE, "notes-palette-path"));
        if (note.snippet) {
            const snippet = document.createElement("small");
            snippet.className = "sub";
            marked(snippet, note.snippet);
            row.append(snippet);
        }
        row.addEventListener("click", () => this.choose(index));
        row.addEventListener("dblclick", () => this.events.open(note));
        return row;
    }
}

function dayGroup(at: number, today: number): string {
    if (at >= today) return "Today";
    if (at >= today - DAY) return "Yesterday";
    if (at >= today - 7 * DAY) return "Past week";
    if (at >= today - 30 * DAY) return "Past 30 days";
    return "Older";
}
