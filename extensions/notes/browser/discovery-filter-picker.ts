import { button, select } from "./discovery-dom.ts";
import { placeUnder } from "./discovery-popover.ts";
import type { FilterKind, FilterSet } from "./discovery-types.ts";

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

export interface FilterPickerEvents {
    add(kind: FilterKind, value: string): boolean;
    remove(kind: FilterKind, value: string): void;
}

export class FilterPicker {
    readonly element = document.createElement("div");
    readonly toggle: HTMLButtonElement;
    private readonly kind = select<FilterKind>("Filter", FILTER_KINDS);
    private readonly value = document.createElement("input");

    constructor(private readonly events: FilterPickerEvents) {
        this.toggle = button("+ Filter", () => {}, "notes-palette-chip notes-filter-toggle");
        this.toggle.popoverTargetElement = this.element;
        this.element.popover = "auto";
        this.element.className = "notes-filter-picker";
        const form = document.createElement("form");
        this.value.required = true;
        this.value.maxLength = 120;
        this.value.placeholder = "Tag name";
        this.value.setAttribute("aria-label", "Filter value");
        const add = document.createElement("button");
        add.textContent = "Add filter";
        add.className = "notes-filter-add";
        form.append(this.kind, " ", this.value, add);
        this.element.append(form);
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
            if (!events.add(this.kind.value as FilterKind, this.value.value.trim())) return;
            this.value.value = "";
            this.element.hidePopover();
            this.toggle.focus();
        });
        this.element.addEventListener("toggle", event => {
            if ((event as ToggleEvent).newState !== "open") return;
            placeUnder(this.element, this.toggle, "start");
            this.kind.focus();
        });
    }

    chips(filters: FilterSet): HTMLButtonElement[] {
        const chips: HTMLButtonElement[] = [];
        for (const kind of Object.keys(CHIP_LABELS) as FilterKind[]) {
            const value = filters[kind];
            if (value === undefined) continue;
            for (const item of typeof value === "string" ? [value] : value) {
                const label = `${CHIP_LABELS[kind]} ${item}`;
                const chip = button(`${label} ×`, () => this.events.remove(kind, item), "notes-palette-chip notes-filter-chip");
                chip.dataset.kind = kind;
                chip.setAttribute("aria-label", `Remove ${label}`);
                chips.push(chip);
            }
        }
        return chips;
    }
}
