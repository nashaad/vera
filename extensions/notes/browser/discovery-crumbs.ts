import { button } from "./discovery-dom.ts";

export class Crumbs {
    readonly back: HTMLButtonElement;

    constructor(back: () => void) {
        this.back = button("‹", back, "notes-back");
        this.back.setAttribute("aria-label", "Back");
        this.back.title = "Return to previous location";
        this.back.hidden = true;
    }

    render(canGoBack: boolean): void {
        this.back.hidden = !canGoBack;
    }
}
