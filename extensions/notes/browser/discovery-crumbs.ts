import { button } from "./discovery-dom.ts";
import type { FolderStep } from "./discovery-types.ts";

export class Crumbs {
    readonly element = document.createElement("div");
    readonly back: HTMLButtonElement;
    private readonly path = document.createElement("span");

    constructor(back: () => void, private readonly go: (folder: string) => void) {
        this.element.className = "notes-crumb";
        this.back = button("‹ Back", back);
        this.back.setAttribute("aria-label", "Back");
        this.back.title = "Return to previous location";
        this.back.disabled = true;
        this.element.append(this.back, " ", this.path);
    }

    render(chain: readonly FolderStep[], canGoBack: boolean): void {
        this.path.replaceChildren();
        for (const step of chain) this.path.append(" / ", button(step.title, () => this.go(step.id)));
        this.back.disabled = !canGoBack;
    }
}
