import { button, text } from "./discovery-dom.ts";
import type { Row } from "./discovery-types.ts";
import { attachNoteDrag, type NoteDragDesktop } from "./note-drag.ts";

export interface FolderPageEvents {
    rename(heading: HTMLElement): void;
    intro(value: string): void;
    open(row: Row): void;
    move(): void;
}

export interface FolderContent {
    readonly title: string;
    readonly introduction: string;
    readonly contents: readonly Row[];
}

// The root folder is virtual, so its page has no name, introduction or move.
export class FolderPage {
    readonly element = document.createElement("div");
    private readonly heading = document.createElement("h2");
    private readonly intro = document.createElement("textarea");

    constructor(readonly id: string, private readonly events: FolderPageEvents, private readonly desktop: NoteDragDesktop) {
        this.element.className = "notes-folder-page";
        if (id) {
            this.heading.tabIndex = 0;
            this.heading.addEventListener("click", () => events.rename(this.heading));
            this.heading.addEventListener("keydown", event => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                events.rename(this.heading);
            });
            this.intro.setAttribute("aria-label", "Collection introduction");
            this.intro.maxLength = 8192;
            this.intro.addEventListener("change", () => events.intro(this.intro.value));
        }
    }

    render(content: FolderContent): void {
        if (this.element.querySelector(".notes-rename")) return;
        this.heading.textContent = content.title;
        if (document.activeElement !== this.intro) this.intro.value = content.introduction;
        const rows = content.contents.map(row => {
            const node = button(row.title || "Untitled note", () => this.events.open(row));
            if (row.kind === "note") attachNoteDrag(node, row.id, this.desktop);
            return node;
        });
        const parts: HTMLElement[] = [this.heading];
        if (this.id) parts.push(this.intro);
        parts.push(text("h3", "Contents"), ...rows);
        if (!rows.length) parts.push(text("p", "Empty folder", "notes-empty"));
        if (this.id) parts.push(button("Move to…", () => this.events.move(), "notes-folder-move"));
        this.element.replaceChildren(...parts);
    }
}
