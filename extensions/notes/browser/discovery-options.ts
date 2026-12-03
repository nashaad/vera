import { sortLabels } from "../discovery-sort.ts";
import { button } from "./discovery-dom.ts";
import type { ParsedQuery } from "./discovery-query-syntax.ts";

export interface SearchOptionsEvents {
    sort(value: string): void;
    flat(): void;
    pin(): void;
}

export class SearchOptions {
    readonly element = document.createElement("details");
    readonly sort = document.createElement("select");
    readonly flat = document.createElement("input");
    private readonly titlesOnly = document.createElement("input");
    private readonly moreContext = document.createElement("input");
    private readonly explain = document.createElement("input");
    private readonly pin: HTMLButtonElement;
    private readonly explanation = document.createElement("p");

    constructor(list: HTMLElement, events: SearchOptionsEvents) {
        this.element.className = "notes-search-options";
        const summary = document.createElement("summary");
        summary.textContent = "Search options";
        const settings = document.createElement("div");
        settings.className = "search-settings";
        for (const [value, label] of Object.entries(sortLabels)) {
            this.sort.add(Object.assign(document.createElement("option"), { value, textContent: label }));
        }
        this.sort.addEventListener("change", () => events.sort(this.sort.value));
        const check = (input: HTMLInputElement, label: string, change: () => void): HTMLLabelElement => {
            input.type = "checkbox";
            input.addEventListener("change", change);
            const wrap = document.createElement("label");
            wrap.append(input, ` ${label}`);
            return wrap;
        };
        const sortLabel = document.createElement("label");
        sortLabel.append("Sort ", this.sort);
        this.pin = button("Pin search", () => events.pin(), "notes-pin-search");
        this.pin.title = "Bookmark this search";
        this.explanation.className = "notes-explanation";
        this.explanation.hidden = true;
        settings.append(
            sortLabel,
            check(this.titlesOnly, "Titles only", () => list.classList.toggle("titlesOnly", this.titlesOnly.checked)),
            check(this.moreContext, "Show more context", () => list.classList.toggle("expandedSnippets", this.moreContext.checked)),
            check(this.explain, "Explain search", () => { this.explanation.hidden = !this.explain.checked; }),
            this.pin,
            check(this.flat, "Include subfolders", () => events.flat()),
            this.explanation,
        );
        this.element.append(summary, settings);
    }

    describe(parsed: ParsedQuery, searching: boolean): void {
        const parts = [parsed.scope === "all" ? "Across all folders" : "In this folder and its descendants"];
        if (parsed.title) parts.push(`title contains “${parsed.title}”`);
        if (parsed.text) parts.push(`match ${parsed.text.split(/\s+/).join(" AND ")}`);
        this.explanation.textContent = parts.join(", ");
        this.pin.disabled = !searching || Boolean(parsed.error);
    }
}
