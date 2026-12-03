import { button } from "./discovery-dom.ts";

const PARTS = [["Search controls", "search"], ["Folder tree", "tree"], ["Results list", "results"]] as const;

// Turning off the last part hides Discovery instead, leaving the editor alone.
export class DiscoveryParts {
    readonly menu = document.createElement("details");
    readonly toggle: HTMLButtonElement;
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
        summary.textContent = "View";
        const panel = document.createElement("div");
        for (const [label, key] of PARTS) {
            const item = document.createElement("label");
            const check = document.createElement("input");
            check.type = "checkbox";
            check.checked = true;
            check.addEventListener("change", () => {
                discovery.classList.toggle(`hide-${key}`, !check.checked);
                if (check.checked || panel.querySelector("input:checked")) return;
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
