export function sizeMenu(menu: HTMLElement): { width: number; height: number; margin: number } {
    const doc = menu.ownerDocument;
    const view = doc.defaultView!;
    const space = Number.parseFloat(view.getComputedStyle(menu).getPropertyValue("--vera-space"));
    const margin = Math.max(0, (Number.isFinite(space) ? space : 4) * 2);
    const width = doc.documentElement.clientWidth;
    const height = doc.documentElement.clientHeight;
    menu.style.boxSizing = "border-box";
    menu.style.width = "max-content";
    menu.style.minWidth = "0";
    menu.style.maxWidth = `${Math.max(0, width - margin * 2)}px`;
    menu.style.maxHeight = `${Math.max(0, height - margin * 2)}px`;
    menu.style.overflow = "auto";
    return { width, height, margin };
}

export function boundMenuPosition(value: number, size: number, frame: number, margin: number): number {
    return Math.max(margin, Math.min(value, frame - margin - size));
}

export interface AccessibleMenuOptions {
    icon?: "more" | "upload";
    className?: string;
}

export class AccessibleMenu {
    public readonly element: HTMLElement;
    public readonly trigger: HTMLButtonElement;
    public readonly menu: HTMLElement;
    private readonly document: Document;
    private readonly window: Window;
    private destroyed = false;

    constructor(label: string, options: AccessibleMenuOptions = {}) {
        this.document = document;
        this.window = this.document.defaultView!;
        this.element = this.document.createElement("div");
        this.element.className = ["notes-menu", options.className].filter(Boolean).join(" ");
        this.trigger = this.document.createElement("button");
        this.trigger.className = "notes-menu-trigger";
        this.trigger.type = "button";
        this.trigger.setAttribute("aria-label", options.icon === "more" ? "More" : label);
        this.trigger.setAttribute("aria-haspopup", "menu");
        this.trigger.setAttribute("aria-expanded", "false");
        if (options.icon) {
            const svg = this.document.createElementNS("http://www.w3.org/2000/svg", "svg");
            svg.setAttribute("viewBox", "0 0 24 24");
            svg.setAttribute("aria-hidden", "true");
            svg.setAttribute("fill", "none");
            svg.setAttribute("stroke", "currentColor");
            svg.setAttribute("stroke-width", "2");
            svg.setAttribute("stroke-linecap", "round");
            svg.setAttribute("stroke-linejoin", "round");
            const path = this.document.createElementNS("http://www.w3.org/2000/svg", "path");
            path.setAttribute("d", options.icon === "more" ? "M5 12h.01M12 12h.01M19 12h.01" : "M12 16V4M7 9l5-5 5 5M4 17v3h16v-3");
            svg.append(path);
            this.trigger.append(svg);
            if (options.icon === "upload") this.trigger.append(this.document.createTextNode(label));
        } else {
            this.trigger.textContent = label;
        }
        this.menu = this.document.createElement("div");
        this.menu.className = "notes-menu-popup";
        this.menu.setAttribute("role", "menu");
        this.menu.setAttribute("aria-label", label);
        this.menu.hidden = true;
        this.menu.style.position = "fixed";
        this.element.append(this.trigger, this.menu);
        this.trigger.addEventListener("click", this.onTriggerClick);
        this.trigger.addEventListener("keydown", this.onTriggerKeydown);
        this.menu.addEventListener("keydown", this.onMenuKeydown);
        this.menu.addEventListener("click", this.onItemClick, true);
    }

    open(first: "first" | "last" = "first"): void {
        if (this.destroyed) return;
        if (this.menu.hidden) {
            this.menu.hidden = false;
            this.trigger.setAttribute("aria-expanded", "true");
            this.document.addEventListener("pointerdown", this.onPointerDown, true);
            this.document.addEventListener("focusin", this.onFocusIn);
            this.window.addEventListener("resize", this.position);
            this.window.addEventListener("scroll", this.position, true);
        }
        this.position();
        const items = this.items();
        (first === "last" ? items.at(-1) : items[0])?.focus();
    }

    close(returnFocus = true): void {
        if (this.menu.hidden) return;
        this.menu.hidden = true;
        this.trigger.setAttribute("aria-expanded", "false");
        this.document.removeEventListener("pointerdown", this.onPointerDown, true);
        this.document.removeEventListener("focusin", this.onFocusIn);
        this.window.removeEventListener("resize", this.position);
        this.window.removeEventListener("scroll", this.position, true);
        if (returnFocus) this.trigger.focus();
    }

    destroy(): void {
        this.close(false);
        this.destroyed = true;
        this.trigger.removeEventListener("click", this.onTriggerClick);
        this.trigger.removeEventListener("keydown", this.onTriggerKeydown);
        this.menu.removeEventListener("keydown", this.onMenuKeydown);
        this.menu.removeEventListener("click", this.onItemClick, true);
    }

    private items(): HTMLButtonElement[] {
        return Array.from(this.menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"], button[role="menuitemradio"]'))
            .filter((item) => !item.matches(":disabled") && item.getAttribute("aria-disabled") !== "true" && !item.hidden);
    }

    private readonly onTriggerClick = (): void => {
        if (this.menu.hidden) this.open();
        else this.close();
    };

    private readonly onTriggerKeydown = (event: KeyboardEvent): void => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        this.open(event.key === "ArrowUp" ? "last" : "first");
    };

    private readonly onMenuKeydown = (event: KeyboardEvent): void => {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            this.close();
            return;
        }
        const items = this.items();
        const index = items.indexOf(this.document.activeElement as HTMLButtonElement);
        let target: HTMLButtonElement | undefined;
        if (event.key === "Home") target = items[0];
        else if (event.key === "End") target = items.at(-1);
        else if (event.key === "ArrowDown") target = items[(index + 1) % items.length];
        else if (event.key === "ArrowUp") target = items[(index < 0 ? 0 : index - 1 + items.length) % items.length];
        else if ((event.key === "Enter" || event.key === " ") && index >= 0) {
            event.preventDefault();
            items[index]!.click();
            return;
        } else return;
        event.preventDefault();
        target?.focus();
    };

    private readonly onItemClick = (event: MouseEvent): void => {
        const target = event.target as Element | null;
        const item = target?.closest('button[role="menuitem"], button[role="menuitemradio"]');
        if (item && this.menu.contains(item) && this.items().includes(item as HTMLButtonElement)) this.close();
    };

    private readonly onPointerDown = (event: Event): void => {
        if (this.element.contains(event.target as Node)) return;
        event.preventDefault();
        this.close();
    };

    private readonly onFocusIn = (event: FocusEvent): void => {
        if (!this.element.contains(event.target as Node)) this.close(false);
    };

    private readonly position = (): void => {
        const { width, height, margin } = sizeMenu(this.menu);
        const anchor = this.trigger.getBoundingClientRect();
        const rect = this.menu.getBoundingClientRect();
        const preferredLeft = (anchor.left + anchor.right) / 2 >= width / 2
            ? anchor.right - rect.width
            : anchor.left;
        const below = anchor.bottom;
        const above = anchor.top - rect.height;
        const preferredTop = below + rect.height <= height - margin ? below : above >= margin ? above : below;
        this.menu.style.left = `${boundMenuPosition(preferredLeft, rect.width, width, margin)}px`;
        this.menu.style.top = `${boundMenuPosition(preferredTop, rect.height, height, margin)}px`;
    };
}
