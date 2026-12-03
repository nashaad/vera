import { button } from "./discovery-dom.ts";
import { placeUnder } from "./discovery-popover.ts";

const PARTS = [["Folder tree", "tree"], ["Notes list", "results"]] as const;
const LAYOUTS = [["auto", "Auto"], ["side", "Side by side"], ["stacked", "Stacked"]] as const;

// Turning off the last part hides Discovery instead, leaving the editor alone.
export class DiscoveryParts {
    readonly menu = document.createElement("details");
    readonly toggle: HTMLButtonElement;
    private readonly panel = document.createElement("div");
    private readingOnly = false;
    private readonly dismiss = (event: Event): void => {
        if (!this.menu.open) return;
        if (event.type === "pointerdown" && this.menu.contains(event.target as Node)) return;
        if (event.type === "keydown" && (event as KeyboardEvent).key !== "Escape") return;
        this.menu.open = false;
        if (event.type !== "keydown") return;
        event.preventDefault();
        event.stopPropagation();
        this.menu.querySelector("summary")!.focus();
    };

    constructor(private readonly layout: HTMLElement, discovery: HTMLElement) {
        this.menu.className = "discovery-parts";
        const summary = document.createElement("summary");
        summary.textContent = "⋯";
        summary.setAttribute("aria-label", "View");
        summary.title = "View";
        const panel = this.panel;
        for (const [label, key] of PARTS) {
            const item = document.createElement("label");
            const check = document.createElement("input");
            check.type = "checkbox";
            check.checked = true;
            check.dataset.part = key;
            check.addEventListener("change", () => {
                discovery.classList.toggle(`hide-${key}`, !check.checked);
                if (check.checked || panel.querySelector("[data-part]:checked")) return;
                check.checked = true;
                discovery.classList.remove(`hide-${key}`);
                this.menu.open = false;
                this.setReadingOnly(true);
                this.toggle.focus();
            });
            item.append(check, label);
            panel.append(item);
        }
        this.menu.append(summary, panel);
        // Fixed placement so a narrow pane's overflow does not clip the panel.
        this.menu.addEventListener("toggle", () => {
            if (this.menu.open) placeUnder(panel, summary, "end");
        });
        this.menu.addEventListener("focusout", event => {
            const next = event.relatedTarget as Node | null;
            if (next && !this.menu.contains(next)) this.menu.open = false;
        });
        this.toggle = button("Hide Discovery", () => this.setReadingOnly(!this.readingOnly), "reading-toggle");
        this.toggle.setAttribute("aria-controls", discovery.id);
        this.toggle.setAttribute("aria-expanded", "true");
        document.addEventListener("pointerdown", this.dismiss, true);
        document.addEventListener("keydown", this.dismiss, true);
        window.addEventListener("blur", this.dismiss);
    }

    addOptions(sort: HTMLSelectElement, flat: HTMLInputElement): void {
        sort.setAttribute("aria-label", "Sort notes");
        const sorting = document.createElement("label");
        sorting.className = "discovery-parts-sort";
        sorting.append("Sort", sort);
        const subfolders = document.createElement("label");
        subfolders.append(flat, "Include subfolders");
        const arrange = document.createElement("select");
        arrange.setAttribute("aria-label", "Layout");
        for (const [value, label] of LAYOUTS) arrange.add(Object.assign(document.createElement("option"), { value, textContent: label }));
        // Auto stacks Discovery over the note only when the window is narrow.
        arrange.addEventListener("change", () => {
            this.layout.classList.toggle("layout-side", arrange.value === "side");
            this.layout.classList.toggle("layout-stacked", arrange.value === "stacked");
        });
        const layout = document.createElement("label");
        layout.className = "discovery-parts-sort";
        layout.append("Layout", arrange);
        this.panel.append(document.createElement("hr"), sorting, subfolders, document.createElement("hr"), layout);
    }

    setReadingOnly(value: boolean): void {
        this.readingOnly = value;
        this.layout.classList.toggle("reading-only", value);
        this.toggle.textContent = value ? "Show Discovery" : "Hide Discovery";
        this.toggle.setAttribute("aria-expanded", String(!value));
    }

    stop(): void {
        document.removeEventListener("pointerdown", this.dismiss, true);
        document.removeEventListener("keydown", this.dismiss, true);
        window.removeEventListener("blur", this.dismiss);
    }
}
