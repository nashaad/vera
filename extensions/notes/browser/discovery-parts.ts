import { button } from "./discovery-dom.ts";
import { placeUnder } from "./discovery-popover.ts";
import type { DiscoveryLayout } from "../discovery-layout-values.ts";

const PARTS = [["Folder tree", "tree"], ["Notes list", "results"]] as const;
type PartKey = (typeof PARTS)[number][1];
const LAYOUTS = [["auto", "Auto"], ["side", "Side by side"], ["stacked", "Stacked"]] as const;
const VIEWS = [["tree", "Tree with notes"], ["split", "Tree and list"]] as const;
type Arrangement = DiscoveryLayout["arrange"];

// Turning off the last part hides Discovery instead, leaving the editor alone.
export class DiscoveryParts {
    readonly menu = document.createElement("details");
    readonly toggle: HTMLButtonElement;
    private readonly panel = document.createElement("div");
    private readingOnly = false;
    onShape: (treeOnly: boolean) => void = () => {};
    onChoose: (view: "tree" | "split") => void = () => {};
    onPart: (part: PartKey, shown: boolean) => void = () => {};
    onArrange: (arrange: Arrangement) => void = () => {};
    private readonly viewSelect = document.createElement("select");
    private readonly arrangeSelect = document.createElement("select");
    private shaped: readonly HTMLElement[] = [];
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

    constructor(private readonly layout: HTMLElement, private readonly discovery: HTMLElement) {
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
                if (!check.checked && !panel.querySelector("[data-part]:checked")) {
                    check.checked = true;
                    discovery.classList.remove(`hide-${key}`);
                    this.menu.open = false;
                    this.setReadingOnly(true);
                    this.toggle.focus();
                    return;
                }
                discovery.classList.toggle(`hide-${key}`, !check.checked);
                this.onPart(key, check.checked);
            });
            item.append(check, label);
            panel.append(item);
        }
        this.menu.append(summary, panel);
        this.menu.addEventListener("toggle", () => this.placeMenu());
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
        const view = this.viewSelect;
        view.setAttribute("aria-label", "Notes view");
        for (const [value, label] of VIEWS) view.add(Object.assign(document.createElement("option"), { value, textContent: label }));
        view.addEventListener("change", () => {
            const chosen = view.value === "tree" ? "tree" : "split";
            this.setView(chosen);
            this.placeMenu();
            this.onChoose(chosen);
        });
        const viewing = dropdownRow("View", view);

        sort.setAttribute("aria-label", "Sort notes");
        const sorting = dropdownRow("Sort", sort);
        const subfolders = document.createElement("label");
        subfolders.append(flat, "Include subfolders");
        const arrange = this.arrangeSelect;
        arrange.setAttribute("aria-label", "Layout");
        for (const [value, label] of LAYOUTS) arrange.add(Object.assign(document.createElement("option"), { value, textContent: label }));
        arrange.addEventListener("change", () => {
            this.setArrange(arrange.value as Arrangement);
            this.placeMenu();
            this.onArrange(arrange.value as Arrangement);
        });
        const layout = dropdownRow("Layout", arrange);

        const partChecks = Array.from(this.panel.children) as HTMLElement[];
        this.panel.replaceChildren(viewing, ...partChecks, document.createElement("hr"), sorting, subfolders, layout);
        this.shaped = [...partChecks, subfolders];
    }

    // Fixed placement so a narrow pane's overflow does not clip the panel.
    // A new view or layout resizes the column, which moves the button.
    private placeMenu(): void {
        if (this.menu.open) placeUnder(this.panel, this.menu.querySelector("summary")!, "end");
    }

    setView(view: "tree" | "split"): void {
        const treeOnly = view === "tree";
        this.viewSelect.value = view;
        this.discovery.classList.toggle("tree-only", treeOnly);
        for (const item of this.shaped) item.hidden = treeOnly;
        this.onShape(treeOnly);
    }

    // The saved parts and Layout. A single tree always shows both parts.
    showLayout(saved: Pick<DiscoveryLayout, "showTree" | "showList" | "arrange">, treeOnly: boolean): void {
        this.setPart("tree", treeOnly || saved.showTree);
        this.setPart("results", treeOnly || saved.showList);
        this.setArrange(saved.arrange);
    }

    private setPart(part: PartKey, shown: boolean): void {
        const check = this.panel.querySelector<HTMLInputElement>(`[data-part="${part}"]`)!;
        check.checked = shown;
        this.discovery.classList.toggle(`hide-${part}`, !shown);
    }

    private setArrange(arrange: Arrangement): void {
        this.arrangeSelect.value = arrange;
        this.layout.classList.toggle("layout-side", arrange === "side");
        this.layout.classList.toggle("layout-stacked", arrange === "stacked");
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

function dropdownRow(text: string, control: HTMLSelectElement): HTMLLabelElement {
    const row = document.createElement("label");
    row.className = "discovery-parts-sort";
    row.append(text, control);
    return row;
}
