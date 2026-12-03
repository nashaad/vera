import { sortLabels } from "../discovery-sort.ts";
import { SEARCH_LIMIT_MESSAGE, searchWords } from "../search-query.ts";
import type { DiscoveryNote } from "../types.ts";
import type { NotesApi } from "./api.ts";
import { showContextMenu, type ContextMenuItem } from "./context-menu.ts";
import { askName, button, message, text } from "./discovery-dom.ts";
import { FilterPicker } from "./discovery-filter-picker.ts";
import { addFilter, removeFilter } from "./discovery-filters.ts";
import { placeUnder } from "./discovery-popover.ts";
import { composeQuery, parseQuery } from "./discovery-query-syntax.ts";
import { SearchResults } from "./discovery-search-results.ts";
import {
    connectionError, hasFilters, PAGE_SIZE, queryFilters,
    type FilterKind, type FilterSet, type FolderStep, type SavedSearch, type SearchMethod,
} from "./discovery-types.ts";

export interface PaletteStart {
    readonly folder: FolderStep;
    readonly saved?: SavedSearch;
    readonly filters?: FilterSet;
}

export interface PaletteActions {
    // Resolves false when the open note could not be saved first.
    open(id: string): Promise<boolean>;
    pinned(title: string): void;
    error(error?: unknown): void;
    closed(): void;
}

const SEARCH_DELAY = 250;
const PREVIEW_DELAY = 120;
const PREVIEW_CHARS = 4000;
const RECENT_SORT = "modifiedDesc";

// Built on open and removed on close, so nothing it fetched outlives it.
export class SearchPalette {
    readonly dialog = document.createElement("dialog");
    private readonly input = document.createElement("input");
    private readonly chipRow = document.createElement("div");
    private readonly titleOnly: HTMLButtonElement;
    private readonly scope: HTMLButtonElement;
    private readonly method: HTMLButtonElement;
    private readonly filterPicker: FilterPicker;
    private readonly results: SearchResults;
    private readonly preview = document.createElement("aside");
    private readonly count = document.createElement("span");
    private readonly previous: HTMLButtonElement;
    private readonly next: HTMLButtonElement;
    private readonly settings = document.createElement("div");
    private readonly settingsToggle: HTMLButtonElement;
    private readonly sort = document.createElement("select");
    private readonly moreContext = document.createElement("input");
    private readonly pin: HTMLButtonElement;
    private filters: FilterSet;
    private here: boolean;
    private searchMethod: SearchMethod;
    private titled: boolean;
    private page = 0;
    private ticket = 0;
    private previewTicket = 0;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private previewTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly api: NotesApi, private readonly actions: PaletteActions, private readonly start: PaletteStart) {
        const saved = start.saved;
        const parsed = parseQuery(saved?.query ?? "");
        this.here = parsed.scope === "here";
        this.titled = Boolean(parsed.title);
        this.searchMethod = saved?.method ?? "keyword";
        this.filters = saved?.filters ?? start.filters ?? {};

        this.dialog.className = "notes-palette";
        this.dialog.setAttribute("aria-label", "Search notes");
        this.input.type = "search";
        this.input.className = "notes-palette-input";
        this.input.setAttribute("aria-label", "Search notes");
        this.input.placeholder = "Search notes…";
        this.input.autocomplete = "off";
        this.input.setAttribute("aria-controls", "notes-palette-results");
        this.input.value = [parsed.title, parsed.text].filter(Boolean).join(" ");

        this.titleOnly = button("Aa Title only", () => {
            this.titled = !this.titled;
            this.restart();
        }, "notes-palette-chip");
        this.scope = button("", () => this.choose(this.scope, [
            { label: "All folders", run: () => { this.here = false; this.restart(); } },
            { label: `In ${start.folder.title}`, run: () => { this.here = true; this.restart(); } },
        ]), "notes-palette-chip");
        this.scope.setAttribute("aria-haspopup", "menu");
        this.method = button("", () => this.choose(this.method, [
            { label: "Keyword", run: () => { this.searchMethod = "keyword"; this.restart(); } },
            { label: "Semantic", run: () => { this.searchMethod = "semantic"; this.restart(); } },
        ]), "notes-palette-chip");
        this.method.setAttribute("aria-haspopup", "menu");
        this.filterPicker = new FilterPicker({
            add: (kind, value) => this.addFilter(kind, value),
            remove: (kind, value) => {
                this.filters = removeFilter(this.filters, kind, value);
                this.restart();
            },
        });
        this.chipRow.className = "notes-palette-chips";

        this.results = new SearchResults({
            select: note => this.showPreview(note),
            open: note => void this.openNote(note),
        });
        this.preview.className = "notes-palette-preview";

        this.previous = button("‹", () => this.turn(-1), "notes-palette-page");
        this.previous.setAttribute("aria-label", "Previous page");
        this.next = button("›", () => this.turn(1), "notes-palette-page");
        this.next.setAttribute("aria-label", "Next page");
        this.settingsToggle = button("", () => {}, "notes-palette-settings-toggle");
        this.settingsToggle.append(sliders());
        this.settingsToggle.setAttribute("aria-label", "Search settings");
        this.settingsToggle.title = "Search settings";
        this.settingsToggle.popoverTargetElement = this.settings;
        this.pin = button("Pin search", () => void this.pinSearch(), "notes-pin-search");
        this.pin.title = "Bookmark this search";
        this.buildSettings(saved?.sort);

        const head = document.createElement("div");
        head.className = "notes-palette-head";
        head.append(this.input, button("×", () => this.dialog.close(), "notes-palette-close"));
        head.lastElementChild!.setAttribute("aria-label", "Close search");
        const body = document.createElement("div");
        body.className = "notes-palette-body";
        body.append(this.results.element, this.preview);
        const footer = document.createElement("footer");
        footer.className = "notes-palette-footer";
        const hint = text("span", "↑↓ Select · ↵ Open in new tab · Esc Close", "notes-palette-hint");
        footer.append(hint, this.count, this.previous, this.next, this.settingsToggle);
        this.dialog.append(head, this.chipRow, body, footer, this.filterPicker.element, this.settings);

        this.input.addEventListener("input", () => this.typed());
        this.input.addEventListener("keydown", event => this.key(event));
        this.dialog.addEventListener("click", event => {
            if (event.target === this.dialog) this.dialog.close();
        });
        this.dialog.addEventListener("close", () => this.dispose());
    }

    show(host: HTMLElement): void {
        host.append(this.dialog);
        this.dialog.showModal();
        this.input.focus();
        this.restart();
    }

    private buildSettings(sort: string | undefined): void {
        this.settings.popover = "auto";
        this.settings.className = "notes-search-settings";
        this.sort.setAttribute("aria-label", "Sort");
        this.sort.add(Object.assign(document.createElement("option"), { value: "", textContent: "Best match" }));
        for (const [value, label] of Object.entries(sortLabels)) {
            if (value === "relevance") continue;
            this.sort.add(Object.assign(document.createElement("option"), { value, textContent: label }));
        }
        this.sort.value = sort && sort !== "relevance" ? sort : "";
        this.sort.addEventListener("change", () => this.restart());
        const sortLabel = document.createElement("label");
        sortLabel.append("Sort ", this.sort);
        this.moreContext.type = "checkbox";
        this.moreContext.addEventListener("change", () => this.results.element.classList.toggle("expandedSnippets", this.moreContext.checked));
        const more = document.createElement("label");
        more.append(this.moreContext, " Show more context");
        this.settings.append(sortLabel, more, this.pin);
        this.settings.addEventListener("toggle", event => {
            if ((event as ToggleEvent).newState === "open") placeUnder(this.settings, this.settingsToggle, "end");
        });
    }

    private get words(): string {
        return this.input.value.trim().replace(/\s+/g, " ");
    }

    private get searching(): boolean {
        return Boolean(this.words) || hasFilters(this.filters);
    }

    private renderChips(): void {
        const semantic = this.searchMethod === "semantic";
        this.titleOnly.hidden = semantic;
        this.titleOnly.setAttribute("aria-pressed", String(this.titled && !semantic));
        this.scope.textContent = this.here ? `In ${this.start.folder.title} ▾` : "All folders ▾";
        this.scope.setAttribute("aria-label", `Look in: ${this.here ? this.start.folder.title : "All folders"}`);
        this.method.textContent = semantic ? "Semantic ▾" : "Keyword ▾";
        this.method.setAttribute("aria-label", `Method: ${semantic ? "Semantic" : "Keyword"}`);
        this.chipRow.replaceChildren(this.titleOnly, this.scope, this.method, this.filterPicker.toggle, ...this.filterPicker.chips(this.filters));
        this.pin.disabled = !this.searching;
    }

    private choose(anchor: HTMLButtonElement, items: readonly ContextMenuItem[]): void {
        const box = anchor.getBoundingClientRect();
        showContextMenu(this.dialog, box.left, box.bottom + 4, items, () => anchor.focus());
    }

    private addFilter(kind: FilterKind, value: string): boolean {
        const result = addFilter(this.filters, kind, value);
        if (result === undefined) return false;
        if (typeof result === "string") {
            this.results.message(result, true);
            return false;
        }
        this.filters = result;
        this.restart();
        return true;
    }

    private typed(): void {
        this.page = 0;
        this.ticket++;
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.draw();
        }, SEARCH_DELAY);
    }

    private restart(): void {
        this.page = 0;
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = undefined;
        void this.draw();
    }

    private turn(step: -1 | 1): void {
        this.page = Math.max(0, this.page + step);
        void this.draw();
    }

    private async draw(): Promise<void> {
        const version = ++this.ticket;
        this.renderChips();
        const words = this.words;
        const titled = this.titled && this.searchMethod !== "semantic";
        if (searchWords(words) === undefined) {
            this.refuse();
            return;
        }
        const recent = !this.searching;
        const sort = this.sort.value || (recent ? RECENT_SORT : "relevance");
        try {
            const result = await this.api.discover(titled ? "" : words, this.page * PAGE_SIZE, {
                folder: this.here ? this.start.folder.id : undefined,
                descendants: this.here,
                title: titled && words ? words : undefined,
                field: "any",
                method: this.searchMethod,
                sort,
                paths: true,
                filters: queryFilters(this.filters),
            });
            if (version !== this.ticket || !this.dialog.isConnected) return;
            this.results.render(result.notes, sort === RECENT_SORT, recent ? "No notes yet" : "No matching notes");
            if (!result.notes.length) this.preview.replaceChildren();
            const start = this.page * PAGE_SIZE;
            this.count.textContent = result.notes.length ? `${start + 1}–${start + result.notes.length}` : "";
            this.previous.disabled = this.page === 0;
            this.next.disabled = result.nextOffset == null;
        } catch (error) {
            if (version !== this.ticket || !this.dialog.isConnected) return;
            if (error instanceof Error && error.message === SEARCH_LIMIT_MESSAGE) this.refuse();
            else this.results.message(message(connectionError(error)), true);
        }
    }

    private refuse(): void {
        this.results.message(SEARCH_LIMIT_MESSAGE, true);
        this.preview.replaceChildren();
        this.count.textContent = "";
        this.previous.disabled = true;
        this.next.disabled = true;
    }

    private key(event: KeyboardEvent): void {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            this.results.move(event.key === "ArrowDown" ? 1 : -1);
        } else if (event.key === "Enter") {
            event.preventDefault();
            const note = this.results.selected;
            if (note !== undefined) void this.openNote(note);
        } else if (event.key === "Escape") {
            // A search input clears itself on the first Escape instead of closing the dialog.
            event.preventDefault();
            this.dialog.close();
        }
    }

    private showPreview(note: DiscoveryNote): void {
        this.input.setAttribute("aria-activedescendant", this.results.element.querySelector("[aria-selected=true]")?.id ?? "");
        const version = ++this.previewTicket;
        if (this.previewTimer !== undefined) clearTimeout(this.previewTimer);
        this.previewTimer = setTimeout(() => {
            this.previewTimer = undefined;
            void this.api.read(note.id).then(content => {
                if (version !== this.previewTicket || !this.dialog.isConnected) return;
                const body = text("div", content.text.slice(0, PREVIEW_CHARS), "notes-palette-preview-text");
                const head = document.createElement("header");
                head.className = "notes-palette-preview-head";
                const open = button("Open", () => void this.openNote(note), "notes-palette-open");
                open.title = "Open in a new tab (↵)";
                const shortcut = text("kbd", "↵");
                open.append(shortcut);
                head.append(text("p", note.path || "Notes", "notes-palette-preview-path"), open);
                this.preview.replaceChildren(
                    head,
                    text("h2", content.title || "Untitled note"),
                    body,
                );
            }, () => {
                if (version === this.previewTicket) this.preview.replaceChildren(text("p", "Preview unavailable.", "notes-empty"));
            });
        }, PREVIEW_DELAY);
    }

    private async openNote(note: DiscoveryNote): Promise<void> {
        if (await this.actions.open(note.id)) this.dialog.close();
    }

    private async pinSearch(): Promise<void> {
        const title = await askName(this.dialog, "Name this search", this.words);
        if (title === null) return;
        const titled = this.titled && this.searchMethod !== "semantic";
        const saved: SavedSearch = {
            folder: this.start.folder.id,
            query: composeQuery({
                scope: this.here ? "here" : "all",
                field: titled ? "title" : "any",
                title: titled ? this.words : "",
                words: titled ? "" : this.words,
            }),
            filters: this.filters,
            method: this.searchMethod,
            sort: this.sort.value || undefined,
        };
        try {
            await this.api.library("pin", { kind: "search", id: crypto.randomUUID(), title, value: JSON.stringify(saved) });
            this.actions.pinned(title);
        } catch (error) {
            this.actions.error(connectionError(error));
        }
    }

    private dispose(): void {
        this.ticket++;
        this.previewTicket++;
        if (this.timer !== undefined) clearTimeout(this.timer);
        if (this.previewTimer !== undefined) clearTimeout(this.previewTimer);
        this.results.clear();
        this.preview.replaceChildren();
        this.dialog.remove();
        this.actions.closed();
    }
}

function sliders(): SVGSVGElement {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    for (const d of ["M2 4.5h12", "M2 11.5h12"]) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", d);
        svg.append(path);
    }
    for (const [cx, cy] of [[5.5, 4.5], [10.5, 11.5]]) {
        const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        circle.setAttribute("cx", String(cx));
        circle.setAttribute("cy", String(cy));
        circle.setAttribute("r", "1.75");
        svg.append(circle);
    }
    return svg;
}
