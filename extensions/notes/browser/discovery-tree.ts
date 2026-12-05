import type { NotesApi } from "./api.ts";
import type { ContextMenuItem } from "./context-menu.ts";
import { button, text } from "./discovery-dom.ts";
import { PAGE_SIZE, type Entry, type FolderStep, type Pin, type Row, type TagCount } from "./discovery-types.ts";
import { attachRowMenu } from "./row-menu.ts";
import { attachNoteDrag, type NoteDragDesktop } from "./note-drag.ts";
import { Segmented } from "./segmented.ts";

type TreeMode = "folders" | "tags" | "pins";

export interface TreeView {
    readonly folder: string;
    readonly selected: string | undefined;
    readonly chain: readonly FolderStep[];
    // The open folder's rows, or undefined while a search replaces them.
    readonly rows: readonly Row[] | undefined;
    readonly tags: readonly string[];
}

export interface TreeHost {
    view(): TreeView;
    open(row: Row, newTab?: boolean): void;
    nav(folder: string): void;
    tag(tag: string): void;
    pin(pin: Pin): void;
    menu(row: Row, node: HTMLElement): readonly ContextMenuItem[];
    pinMenu(pin: Pin): readonly ContextMenuItem[];
    home(): void;
    error(error: unknown): void;
}

const MAX_DEPTH = 2;
const CLOCK = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/></svg>';

export class Tree {
    readonly element = document.createElement("nav");
    private readonly mode = new Segmented<TreeMode>("Navigation view", [["folders", "Folders"], ["tags", "Tags"], ["pins", "Pinned"]], () => {
        this.offset = 0;
        void this.render();
    });
    private readonly items = document.createElement("div");
    private readonly home = document.createElement("button");
    private readonly expanded = new Set<string>();
    private readonly collapsed = new Set<string>();
    private offset = 0;
    private ticket = 0;
    private stale = false;

    constructor(private readonly api: NotesApi, private readonly host: HTMLElement, private readonly owner: TreeHost, private readonly desktop: NoteDragDesktop) {
        this.element.className = "notes-tree";
        this.element.setAttribute("aria-label", "Discovery navigation");
        this.items.className = "notes-tree-items";
        this.home.type = "button";
        this.home.className = "notes-tree-home";
        this.home.innerHTML = CLOCK;
        this.home.append("Recent");
        this.home.addEventListener("click", () => this.owner.home());
        this.element.append(this.home, this.mode.element, this.items);
    }

    markHome(shown: boolean): void {
        if (shown) this.home.setAttribute("aria-current", "page");
        else this.home.removeAttribute("aria-current");
    }

    // Expansion belongs to one location, so leaving it drops what was opened there.
    reset(folder: string): void {
        this.expanded.clear();
        this.collapsed.delete(folder);
        if (this.mode.value === "folders") this.offset = 0;
    }

    // Called after an inline rename ends, to apply a redraw it held back.
    settle(): void {
        if (this.stale) void this.render();
    }

    stop(): void {
        this.ticket++;
    }

    async render(): Promise<void> {
        const version = ++this.ticket;
        this.stale = false;
        const fragment = document.createDocumentFragment();
        try {
            const mode = this.mode.value;
            if (mode === "tags") await this.tags(fragment);
            else if (mode === "pins") await this.pins(fragment);
            else await this.folders(fragment, version);
        } catch (error) {
            if (version === this.ticket) this.owner.error(error);
            return;
        }
        if (version !== this.ticket) return;
        if (this.items.querySelector(".notes-rename")) {
            this.stale = true;
            return;
        }
        const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".notes-tree-items [data-key]");
        this.items.replaceChildren(fragment);
        if (focused) this.focusKey(focused.dataset.key!);
    }

    private focusKey(key: string): void {
        for (const item of this.items.querySelectorAll<HTMLElement>("[data-key]")) {
            if (item.dataset.key === key) item.focus({ preventScroll: true });
        }
    }

    private async tags(fragment: DocumentFragment): Promise<void> {
        const tags = await this.api.library<TagCount[]>("tags", { offset: this.offset });
        const active = this.owner.view().tags;
        for (const tag of tags.slice(0, PAGE_SIZE)) {
            const entry = button(`#${tag.title} (${tag.total})`, () => this.owner.tag(tag.title));
            entry.setAttribute("aria-current", String(active.includes(tag.title)));
            fragment.append(entry);
        }
        if (!tags.length && !this.offset) fragment.append(text("span", "No tags"));
        this.pager(fragment, "tags", tags.length > PAGE_SIZE);
    }

    private async pins(fragment: DocumentFragment): Promise<void> {
        const pins = await this.api.library<Pin[]>("pins", { offset: this.offset });
        for (const pin of pins.slice(0, PAGE_SIZE)) {
            const entry = button(pin.title, () => this.owner.pin(pin));
            entry.dataset.key = pin.id;
            if (pin.kind === "note") attachNoteDrag(entry, pin.value, this.desktop);
            attachRowMenu({ row: entry, title: pin.title, container: this.host, items: () => this.owner.pinMenu(pin) });
            fragment.append(entry);
        }
        if (!pins.length && !this.offset) fragment.append(text("span", "No pinned items"));
        this.pager(fragment, "pins", pins.length > PAGE_SIZE);
    }

    private pager(fragment: DocumentFragment, noun: string, more: boolean): void {
        const go = (offset: number): void => {
            this.offset = offset;
            void this.render();
        };
        if (this.offset) fragment.append(button(`Previous ${noun}`, () => go(this.offset - PAGE_SIZE)));
        if (more) fragment.append(button(`Next ${noun}`, () => go(this.offset + PAGE_SIZE)));
    }

    private async folders(fragment: DocumentFragment, version: number): Promise<void> {
        const view = this.owner.view();
        const base = view.chain.at(-2) ?? view.chain[0]!;
        const parent = view.chain.at(-2);
        if (parent !== undefined) {
            const up = button("↑", () => this.owner.nav(parent.id));
            up.setAttribute("aria-label", `Up to ${parent.title}`);
            fragment.append(up);
        }
        const root: Row = {
            id: base.id,
            title: base.title,
            kind: "folder",
            parent: view.chain.at(-3)?.id ?? "",
            hasChildren: base.id !== view.folder || (view.rows?.length ?? 1) > 0,
        };
        await this.branch(root, 0, fragment, view, version);
    }

    private async branch(row: Row, depth: number, target: DocumentFragment, view: TreeView, version: number): Promise<void> {
        if (version !== this.ticket) return;
        const base = (view.chain.at(-2) ?? view.chain[0])!.id;
        const opened = !this.collapsed.has(row.id) && (row.id === base || row.id === view.folder || this.expanded.has(row.id));
        const wrap = document.createElement("div");
        wrap.className = "notes-tree-entry";
        wrap.style.marginInlineStart = `${depth * 18}px`;
        if (row.kind === "folder" && row.hasChildren) {
            const toggle = button(opened ? "▾" : "▸", () => {
                if (depth === MAX_DEPTH) return this.owner.nav(row.id);
                this.flip(row.id, !opened);
            });
            toggle.title = `Toggle ${row.title}`;
            toggle.setAttribute("aria-label", `Toggle ${row.title}`);
            toggle.setAttribute("aria-expanded", String(opened));
            wrap.append(toggle);
        } else wrap.append(document.createElement("span"));
        const line = button(row.title, event => this.owner.open(row, event.metaKey || event.ctrlKey), "notes-tree-item");
        if (row.kind === "note") attachNoteDrag(line, row.id, this.desktop);
        line.dataset.kind = row.kind;
        line.dataset.key = row.id;
        line.dataset.parent = row.parent;
        line.title = row.title;
        line.setAttribute("aria-current", String(row.id === (view.selected ?? view.folder)));
        line.addEventListener("keydown", event => this.key(event, row, line));
        attachRowMenu({ row: line, title: row.title, container: this.host, items: () => this.owner.menu(row, line) });
        wrap.append(line);
        target.append(wrap);
        if (row.kind !== "folder" || depth >= MAX_DEPTH || !opened) return;
        const children: readonly Row[] = row.id === view.folder && view.rows !== undefined
            ? view.rows
            : (await this.api.library<Entry[]>("entries", { folder: row.id })).map(entry => ({ ...entry, parent: row.id }));
        for (const child of children.slice(0, PAGE_SIZE)) await this.branch(child, depth + 1, target, view, version);
    }

    private flip(id: string, open: boolean): void {
        if (open) {
            this.expanded.add(id);
            this.collapsed.delete(id);
        } else {
            this.expanded.delete(id);
            this.collapsed.add(id);
        }
        void this.render();
    }

    private key(event: KeyboardEvent, row: Row, line: HTMLElement): void {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        const visible = Array.from(this.items.querySelectorAll<HTMLElement>(".notes-tree-item"));
        const index = visible.indexOf(line);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            visible[Math.max(0, Math.min(visible.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
            return;
        }
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        if (row.kind === "folder") this.flip(row.id, event.key === "ArrowRight");
        else if (event.key === "ArrowLeft") this.focusKey(row.parent);
    }
}
