import { button, select } from "./discovery-dom.ts";
import { composeQuery, parseQuery, type ParsedQuery, type SearchField, type SearchScope } from "./discovery-query-syntax.ts";
import type { FilterKind, FilterSet, SearchMethod } from "./discovery-types.ts";

export interface SearchBarEvents {
    query(raw: string): void;
    method(raw: string): void;
    addFilter(kind: FilterKind, value: string): boolean;
    removeFilter(kind: FilterKind, value: string): void;
}

const CHIP_LABELS: Record<FilterKind, string> = {
    include: "Tag has any of",
    exclude: "Exclude tags",
    after: "Modified from",
    through: "Modified through",
    min: "Minimum bytes",
    max: "Maximum bytes",
};

const FILTER_KINDS = [
    ["include", "Tag · has any of"],
    ["exclude", "Tag · excludes"],
    ["after", "Modified · from"],
    ["through", "Modified · through"],
    ["min", "Size · at least (bytes)"],
    ["max", "Size · at most (bytes)"],
] as const;

export class SearchBar {
    readonly element = document.createElement("div");
    readonly picker = document.createElement("div");
    readonly chips = document.createElement("div");
    readonly words = document.createElement("input");
    private readonly raw = document.createElement("input");
    private readonly scope = select<SearchScope>("Search scope", [["here", "This folder"], ["all", "All folders"]]);
    private readonly field = select<SearchField>("Search field", [["any", "Any field"], ["text", "Text"], ["title", "Title"]]);
    private readonly titleChip = document.createElement("span");
    private readonly titleValue = document.createElement("input");
    private readonly method = select<SearchMethod>("Search method", [["keyword", "Keyword"], ["semantic", "Semantic"]]);
    private readonly toggle: HTMLButtonElement;
    private readonly kind = select<FilterKind>("Filter", FILTER_KINDS);
    private readonly value = document.createElement("input");
    private rawMode = false;
    private readonly reposition = (): void => {
        if (this.picker.matches(":popover-open")) this.place();
    };

    constructor(private readonly events: SearchBarEvents) {
        this.element.className = "notes-filterbar";
        this.scope.value = "all";
        this.titleChip.hidden = true;
        this.titleValue.className = "notes-title-value";
        this.titleValue.setAttribute("aria-label", "Title contains");
        this.titleValue.placeholder = "Title contains…";
        this.titleValue.autocomplete = "off";
        this.titleChip.append(this.titleValue);
        this.words.type = "search";
        this.words.className = "notes-search";
        this.words.setAttribute("aria-label", "Search words");
        this.words.placeholder = "Search words…";
        this.raw.type = "search";
        this.raw.className = "notes-query";
        this.raw.setAttribute("aria-label", "Find notes");
        this.raw.hidden = true;
        const clear = button("×", () => this.clear());
        clear.setAttribute("aria-label", "Clear search");
        const mode = button("‹/›", () => this.switchMode());
        mode.setAttribute("aria-label", "Edit query syntax");
        mode.title = "Edit query syntax";
        this.toggle = button("Filters", () => {}, "notes-filter-toggle");
        this.toggle.setAttribute("aria-label", "Filters");
        this.toggle.popoverTargetElement = this.picker;
        this.element.append(this.scope, this.field, this.titleChip, this.method, this.words, clear, mode, this.raw, this.toggle);

        this.scope.addEventListener("change", () => this.compose());
        this.words.addEventListener("input", () => this.compose());
        this.titleValue.addEventListener("input", () => this.compose());
        this.field.addEventListener("change", () => {
            const titled = this.field.value === "title";
            this.titleChip.hidden = !titled;
            if (titled) this.titleValue.focus();
            else this.titleValue.value = "";
            this.compose();
        });
        this.raw.addEventListener("input", () => events.query(this.raw.value));
        this.method.addEventListener("change", () => {
            const parsed = parseQuery(this.raw.value);
            if (this.method.value === "semantic" && !parsed.error) {
                this.raw.value = [parsed.scope === "here" ? "in:here" : "", parsed.title, parsed.text].filter(Boolean).join(" ");
            }
            this.sync(parseQuery(this.raw.value));
            events.method(this.raw.value);
        });

        this.picker.popover = "auto";
        this.picker.className = "notes-filter-picker";
        const form = document.createElement("form");
        this.value.required = true;
        this.value.maxLength = 120;
        this.value.placeholder = "Tag name";
        this.value.setAttribute("aria-label", "Filter value");
        const add = document.createElement("button");
        add.textContent = "Add filter";
        form.append(this.kind, " ", this.value, add);
        this.picker.append(form);
        this.kind.addEventListener("change", () => {
            const kind = this.kind.value as FilterKind;
            const date = kind === "after" || kind === "through";
            const size = kind === "min" || kind === "max";
            this.value.value = "";
            this.value.type = date ? "date" : size ? "number" : "text";
            this.value.min = "0";
            this.value.placeholder = size ? "Bytes" : date ? "" : "Tag name";
        });
        form.addEventListener("submit", event => {
            event.preventDefault();
            if (!events.addFilter(this.kind.value as FilterKind, this.value.value.trim())) return;
            this.value.value = "";
            this.picker.hidePopover();
            this.toggle.focus();
        });
        this.picker.addEventListener("toggle", event => {
            if ((event as ToggleEvent).newState !== "open") return;
            this.place();
            this.kind.focus();
        });
        window.addEventListener("resize", this.reposition);

        this.chips.className = "notes-chips";
        this.chips.setAttribute("aria-label", "Active filters");
    }

    get query(): string {
        return this.raw.value;
    }

    get searchMethod(): SearchMethod {
        return this.method.value as SearchMethod;
    }

    // Writes the raw query and redraws the guided controls from it.
    show(raw: string, method?: SearchMethod): void {
        if (method !== undefined) this.method.value = method;
        this.raw.value = raw;
        this.sync(parseQuery(raw));
    }

    sync(parsed: ParsedQuery): void {
        const active = document.activeElement;
        this.scope.value = parsed.scope;
        if (parsed.bodyOnly) this.field.value = "text";
        else if (parsed.title) this.field.value = "title";
        else if (active !== this.titleValue && active !== this.field) this.field.value = "any";
        if (active !== this.titleValue) this.titleValue.value = parsed.title;
        // Leaves a trailing space alone so typing the next word keeps it.
        if (this.words.value.trim().replace(/\s+/g, " ") !== parsed.text) this.words.value = parsed.text;
        this.field.hidden = this.rawMode || this.method.value === "semantic";
        this.titleChip.hidden = this.field.hidden || this.field.value !== "title";
    }

    setPlaceholder(folder: string): void {
        this.raw.placeholder = `Find in ${folder}`;
    }

    renderChips(filters: FilterSet): void {
        this.chips.replaceChildren();
        for (const kind of Object.keys(CHIP_LABELS) as FilterKind[]) {
            const value = filters[kind];
            if (value === undefined) continue;
            for (const item of typeof value === "string" ? [value] : value) {
                const label = `${CHIP_LABELS[kind]} ${item}`;
                const chip = button(`${label} ×`, () => this.events.removeFilter(kind, item));
                chip.dataset.kind = kind;
                chip.setAttribute("aria-label", `Remove ${label}`);
                this.chips.append(chip);
            }
        }
    }

    dispose(): void {
        window.removeEventListener("resize", this.reposition);
    }

    private compose(): void {
        this.raw.value = composeQuery({
            scope: this.scope.value as SearchScope,
            field: this.field.value as SearchField,
            title: this.titleValue.value,
            words: this.words.value,
        });
        this.events.query(this.raw.value);
    }

    private clear(): void {
        this.scope.value = "all";
        this.field.value = "any";
        this.words.value = "";
        this.titleValue.value = "";
        this.titleChip.hidden = true;
        this.compose();
        (this.rawMode ? this.raw : this.words).focus();
    }

    // Stays in syntax mode while the query has an error, so the error stays visible where it can be fixed.
    private switchMode(): void {
        const parsed = parseQuery(this.raw.value);
        if (this.rawMode && parsed.error) {
            this.raw.focus();
            return;
        }
        this.rawMode = !this.rawMode;
        this.scope.hidden = this.rawMode;
        this.field.hidden = this.rawMode;
        this.words.hidden = this.rawMode;
        this.raw.hidden = !this.rawMode;
        this.sync(parsed);
        (this.rawMode ? this.raw : this.words).focus();
    }

    private place(): void {
        const box = this.toggle.getBoundingClientRect();
        const gap = 6;
        const width = this.picker.offsetWidth;
        const height = this.picker.offsetHeight;
        this.picker.style.left = `${Math.max(gap, Math.min(innerWidth - width - gap, box.right - width))}px`;
        this.picker.style.top = `${box.bottom + gap + height <= innerHeight ? box.bottom + gap : Math.max(gap, box.top - height - gap)}px`;
    }
}
