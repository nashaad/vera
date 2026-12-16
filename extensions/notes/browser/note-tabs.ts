export interface NoteTab {
    readonly id: string | null;
    readonly title: string;
}

export interface NoteTabsEvents {
    activate(index: number): void;
    close(index: number): void;
    add(): void;
    changed(): void;
    dropped(title: string): void;
}

export const NEW_TAB_TITLE = "New tab";
export const MAX_TABS = 20;

// Holds only ids and titles; the page keeps one live editor, for the active tab.
export class NoteTabs {
    readonly element = document.createElement("div");
    private readonly list = document.createElement("div");
    private items: NoteTab[] = [{ id: null, title: NEW_TAB_TITLE }];
    private current = 0;

    constructor(private readonly events: NoteTabsEvents) {
        this.element.className = "notes-tabs";
        this.list.className = "notes-tab-list";
        this.list.setAttribute("role", "tablist");
        this.list.setAttribute("aria-label", "Open notes");
        const add = document.createElement("button");
        add.type = "button";
        add.className = "notes-tab-add";
        add.textContent = "+";
        add.setAttribute("aria-label", "New tab");
        add.title = "New tab";
        add.addEventListener("click", () => events.add());
        this.element.append(this.list, add);
        this.list.addEventListener("keydown", event => this.key(event));
        this.list.addEventListener("scroll", () => this.markOverflow());
        // A mouse wheel only moves vertically, so it scrolls the strip sideways.
        this.list.addEventListener("wheel", event => {
            if (event.deltaX !== 0 || this.list.scrollWidth <= this.list.clientWidth) return;
            event.preventDefault();
            this.list.scrollLeft += event.deltaY;
        }, { passive: false });
        if (typeof ResizeObserver === "function") new ResizeObserver(() => this.markOverflow()).observe(this.list);
        this.render();
    }

    get active(): number {
        return this.current;
    }

    get tabs(): readonly NoteTab[] {
        return this.items;
    }

    find(id: string): number {
        return this.items.findIndex(tab => tab.id === id);
    }

    set(index: number, tab: NoteTab): void {
        this.items[index] = tab;
        this.render();
        this.events.changed();
    }

    // Past the cap, the first tabs are kept and the active one takes the last slot.
    restore(tabs: readonly NoteTab[], active: number): void {
        if (!tabs.length) return;
        const chosen = Math.max(0, Math.min(tabs.length - 1, active));
        const copies = tabs.map(tab => ({ id: tab.id, title: tab.title }));
        if (copies.length <= MAX_TABS) {
            this.items = copies;
            this.current = chosen;
        } else if (chosen < MAX_TABS) {
            this.items = copies.slice(0, MAX_TABS);
            this.current = chosen;
        } else {
            this.items = [...copies.slice(0, MAX_TABS - 1), copies[chosen]!];
            this.current = MAX_TABS - 1;
        }
        this.render();
    }

    // Returns the index of the inserted tab after any trimming to the cap.
    insert(tab: NoteTab): number {
        this.items.splice(this.current + 1, 0, tab);
        let index = this.current + 1;
        let dropped: string | undefined;
        while (this.items.length > MAX_TABS) {
            const drop = this.items.findIndex((_, at) => at !== this.current && at !== index);
            dropped = this.items.splice(drop, 1)[0]!.title;
            if (drop < this.current) this.current--;
            if (drop < index) index--;
        }
        this.render();
        this.events.changed();
        if (dropped !== undefined) this.events.dropped(dropped);
        return index;
    }

    remove(index: number): void {
        this.items.splice(index, 1);
        if (!this.items.length) this.items.push({ id: null, title: NEW_TAB_TITLE });
        if (index < this.current) this.current--;
        this.current = Math.min(this.current, this.items.length - 1);
        this.render();
        this.events.changed();
    }

    select(index: number): void {
        this.current = index;
        this.render();
        this.events.changed();
    }

    rename(id: string, title: string): void {
        let changed = false;
        this.items = this.items.map(tab => {
            if (tab.id !== id || tab.title === title) return tab;
            changed = true;
            return { id, title };
        });
        if (changed) {
            this.render();
            this.events.changed();
        }
    }

    private render(): void {
        const focused = this.list.contains(document.activeElement);
        this.list.replaceChildren(...this.items.map((tab, index) => this.tab(tab, index)));
        // A home on its own is not a document, so the strip shows no tab for it.
        this.element.classList.toggle("lone-home", this.items.length === 1 && this.items[0]!.id === null);
        const active = this.list.querySelector<HTMLElement>("[aria-selected=true]");
        active?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        if (focused) active?.focus();
        this.markOverflow();
    }

    // Fades the edge that has more tabs past it.
    private markOverflow(): void {
        const { scrollLeft, scrollWidth, clientWidth } = this.list;
        this.element.classList.toggle("overflow-start", scrollLeft > 1);
        this.element.classList.toggle("overflow-end", scrollLeft + clientWidth < scrollWidth - 1);
    }

    private tab(tab: NoteTab, index: number): HTMLElement {
        const selected = index === this.current;
        const item = document.createElement("div");
        item.className = "notes-tab";
        item.setAttribute("role", "tab");
        item.setAttribute("aria-selected", String(selected));
        item.tabIndex = selected ? 0 : -1;
        item.title = tab.title;
        const label = document.createElement("span");
        label.className = "notes-tab-title";
        label.textContent = tab.title;
        const close = document.createElement("button");
        close.type = "button";
        close.className = "notes-tab-close";
        close.textContent = "×";
        close.tabIndex = -1;
        close.setAttribute("aria-label", `Close ${tab.title}`);
        close.addEventListener("click", event => {
            event.stopPropagation();
            this.events.close(index);
        });
        if (this.items.length === 1 && tab.id === null) close.hidden = true;
        item.append(icon(), label, close);
        item.addEventListener("click", () => this.events.activate(index));
        item.addEventListener("auxclick", event => {
            if (event.button === 1) this.events.close(index);
        });
        return item;
    }

    private key(event: KeyboardEvent): void {
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            const step = event.key === "ArrowRight" ? 1 : -1;
            this.events.activate((this.current + step + this.items.length) % this.items.length);
        } else if (event.key === "Delete" || event.key === "Backspace") {
            event.preventDefault();
            this.events.close(this.current);
        }
    }
}

function icon(): SVGSVGElement {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("notes-tab-icon");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M3.5 2.5h9v11h-9zM6 6h4M6 8.5h4M6 11h2.5");
    svg.append(path);
    return svg;
}
