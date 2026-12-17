import type { NotesApi } from "./api.ts";
import type { ContextMenuItem } from "./context-menu.ts";
import { button, text } from "./discovery-dom.ts";
import { PAGE_SIZE, type Entry, type FolderStep, type Pin, type Row, type TagCount } from "./discovery-types.ts";
import { attachRowMenu } from "./row-menu.ts";
import { attachNoteDrag, type NoteDragDesktop } from "./note-drag.ts";
import { Segmented } from "./segmented.ts";
import { MAX_OPEN_FOLDERS } from "../desktop-placement.ts";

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
    select(folder: string): void;
    tag(tag: string): void;
    pin(pin: Pin): void;
    menu(row: Row, node: HTMLElement): readonly ContextMenuItem[];
    pinMenu(pin: Pin): readonly ContextMenuItem[];
    rename(row: Row, node: HTMLElement): void;
    foldersChanged(): void;
    modeChanged(folders: boolean): void;
    // from is the parent an item was dragged out of, when it has a tree row.
    drop(items: readonly Dropped[], folder: string): void;
    remove(row: Row): void;
    home(): void;
    error(error: unknown): void;
}

const MAX_DEPTH = 2;
const CLOCK = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/></svg>';

const FOLDER_DRAG = "application/x-vera-folder";

export interface Dropped {
    readonly kind: "note" | "folder";
    readonly id: string;
    readonly from: string | undefined;
}

function draggedNote(data: string | undefined): string | undefined {
    try {
        const item = JSON.parse(data ?? "") as { type?: unknown; id?: unknown };
        return item.type === "notes.note" && typeof item.id === "string" ? item.id : undefined;
    } catch {
        return undefined;
    }
}

export class Tree {
    readonly element = document.createElement("nav");
    private readonly mode = new Segmented<TreeMode>("Navigation view", [["folders", "Folders"], ["tags", "Tags"], ["pins", "Pinned"]], () => {
        this.offset = 0;
        this.owner.modeChanged(this.mode.value === "folders");
        void this.render();
    });
    private readonly items = document.createElement("div");
    private readonly home = document.createElement("button");
    private readonly expanded = new Set<string>();
    private readonly collapsed = new Set<string>();
    // Notes picked with Option or Shift, to be moved together.
    private readonly marked = new Set<string>();
    private anchor: string | undefined;
    private offset = 0;
    private ticket = 0;
    private stale = false;
    private deep = false;
    private readonly shown = new Map<string, number>();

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
        this.acceptDrops();
    }

    // Dropping on a folder, or on a note inside it, moves what is dragged there.
    private acceptDrops(): void {
        const folderAt = (target: EventTarget | null): HTMLElement | undefined => {
            const line = (target as Element | null)?.closest?.(".notes-tree-entry")?.querySelector<HTMLElement>(".notes-tree-item");
            if (!line) return undefined;
            if (line.dataset.kind === "folder") return line;
            return this.items.querySelector<HTMLElement>(`.notes-tree-item[data-key="${CSS.escape(line.dataset.parent ?? "")}"]`) ?? undefined;
        };
        let marked: Element | null | undefined;
        const mark = (entry?: Element | null): void => {
            marked?.removeAttribute("data-drop");
            marked = entry;
            marked?.setAttribute("data-drop", "true");
        };
        this.items.addEventListener("dragover", event => {
            const types = event.dataTransfer?.types;
            const folder = types?.includes("application/x-vera-item") || types?.includes(FOLDER_DRAG) ? folderAt(event.target) : undefined;
            mark(folder?.parentElement);
            if (folder) event.preventDefault();
        });
        this.items.addEventListener("dragleave", event => {
            if (!this.items.contains(event.relatedTarget as Node | null)) mark();
        });
        this.items.addEventListener("dragend", () => mark());
        this.items.addEventListener("drop", event => {
            mark();
            const folder = folderAt(event.target);
            const note = draggedNote(event.dataTransfer?.getData("application/x-vera-item"));
            const moved = event.dataTransfer?.getData(FOLDER_DRAG) || undefined;
            if (!folder || (note === undefined && moved === undefined)) return;
            event.preventDefault();
            const to = folder.dataset.key!;
            const lines = Array.from(this.items.querySelectorAll<HTMLElement>(".notes-tree-item"));
            const held = moved ?? note!;
            const rows = this.marked.has(held)
                ? this.selection(held) ?? []
                : [{ id: held, kind: moved !== undefined ? "folder" as const : "note" as const, parent: lines.find(line => line.dataset.key === held)?.dataset.parent }];
            const dropped = rows
                .map(row => ({ kind: row.kind, id: row.id, from: row.parent }))
                .filter(item => item.from !== to && item.id !== to);
            if (!dropped.length) return;
            this.clearMarks();
            this.addOpen(to);
            this.owner.foldersChanged();
            this.owner.drop(dropped, to);
        });
        this.items.addEventListener("dragstart", event => {
            const id = (event.target as HTMLElement).dataset.key;
            // With Option still held, macOS offers only a copy, which a move-only drag refuses.
            if (event.dataTransfer) event.dataTransfer.effectAllowed = "copyMove";
            if (id === undefined || !this.marked.has(id)) return this.clearMarks();
            if (this.marked.size < 2 || !event.dataTransfer?.setDragImage) return;
            const badge = document.createElement("div");
            badge.className = "notes-drag-count";
            badge.textContent = `${this.marked.size} items`;
            this.element.append(badge);
            event.dataTransfer.setDragImage(badge, 0, 0);
            setTimeout(() => badge.remove(), 0);
        });
        this.items.addEventListener("keydown", event => {
            if (event.key === "Escape") this.clearMarks();
        });
    }

    // Everything that can be selected: each line but the root.
    private pickable(): HTMLElement[] {
        return Array.from(this.items.querySelectorAll<HTMLElement>(".notes-tree-item")).filter(line => line.dataset.key);
    }

    // The selected rows when `id` is one of several. A row inside a selected folder goes with the folder.
    selection(id: string): Row[] | undefined {
        if (this.marked.size < 2 || !this.marked.has(id)) return undefined;
        const lines = this.pickable();
        const parents = new Map(lines.map(line => [line.dataset.key!, line.dataset.parent!]));
        const covered = (key: string): boolean => {
            for (let up = parents.get(key); up; up = parents.get(up)) if (this.marked.has(up)) return true;
            return false;
        };
        return lines.filter(line => this.marked.has(line.dataset.key!) && !covered(line.dataset.key!)).map(line => ({
            id: line.dataset.key!,
            kind: line.dataset.kind as Row["kind"],
            title: line.title,
            parent: line.dataset.parent!,
            hasChildren: false,
        }));
    }

    private mark(id: string, range: boolean): void {
        const ids = this.pickable().map(line => line.dataset.key!);
        const from = ids.indexOf(this.anchor ?? "");
        if (range) {
            const to = ids.indexOf(id);
            for (const each of ids.slice(Math.min(from < 0 ? to : from, to), Math.max(from, to) + 1)) this.marked.add(each);
        } else {
            // The note clicked before the first pick is part of the selection.
            if (!this.marked.size && from >= 0) this.marked.add(this.anchor!);
            if (!this.marked.delete(id)) this.marked.add(id);
            this.anchor = id;
        }
        this.paintMarks();
    }

    private clearMarks(): void {
        if (!this.marked.size) return;
        this.marked.clear();
        this.paintMarks();
    }

    private paintMarks(): void {
        for (const line of this.pickable()) line.parentElement!.toggleAttribute("data-marked", this.marked.has(line.dataset.key!));
    }

    private addOpen(id: string): void {
        // The root has no folder record: storing it makes every session state fail validation.
        if (!id) return;
        this.expanded.add(id);
        this.collapsed.delete(id);
        while (this.expanded.size > MAX_OPEN_FOLDERS) {
            const oldest = this.expanded.values().next().value;
            if (oldest === undefined || oldest === id) break;
            this.expanded.delete(oldest);
        }
    }

    private addClosed(id: string): void {
        if (!id) return;
        this.expanded.delete(id);
        this.collapsed.add(id);
        while (this.collapsed.size > MAX_OPEN_FOLDERS) {
            const oldest = this.collapsed.values().next().value;
            if (oldest === undefined || oldest === id) break;
            this.collapsed.delete(oldest);
        }
    }

    snapshotFolders(): { readonly expanded: readonly string[]; readonly collapsed: readonly string[] } {
        return { expanded: [...this.expanded].slice(0, MAX_OPEN_FOLDERS), collapsed: [...this.collapsed].slice(0, MAX_OPEN_FOLDERS) };
    }

    restoreFolders(expanded: readonly string[], collapsed: readonly string[]): void {
        this.expanded.clear();
        this.collapsed.clear();
        for (const id of expanded.slice(0, MAX_OPEN_FOLDERS)) this.expanded.add(id);
        for (const id of collapsed.slice(0, MAX_OPEN_FOLDERS)) if (!this.expanded.has(id)) this.collapsed.add(id);
    }

    revealFolders(ids: readonly string[]): void {
        for (const id of ids) if (id) this.addOpen(id);
    }

    scrollTo(id: string): void {
        for (const item of this.items.querySelectorAll<HTMLElement>(".notes-tree-item")) {
            if (item.dataset.key === id) item.scrollIntoView?.({ block: "nearest" });
        }
    }

    // Deep mode is one tree: folders open in place at any depth and notes are leaves.
    setDeep(deep: boolean): void {
        if (this.deep === deep) return;
        this.deep = deep;
        this.expanded.clear();
        this.collapsed.clear();
        this.shown.clear();
        if (deep) this.reveal();
        void this.render();
    }

    // Opens the path to the current folder, so what is in it shows.
    reveal(): void {
        for (const step of this.owner.view().chain) if (step.id) this.addOpen(step.id);
    }

    markHome(shown: boolean): void {
        if (shown) this.home.setAttribute("aria-current", "page");
        else this.home.removeAttribute("aria-current");
    }

    // Expansion belongs to one location, so leaving it drops what was opened there.
    reset(folder: string): void {
        // A single tree has one location, so what is open there stays open.
        if (this.deep) return;
        this.expanded.clear();
        this.shown.clear();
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
        // Removing the focused row lets the browser's scroll anchoring move the list.
        const scroll = this.items.scrollTop;
        this.items.replaceChildren(fragment);
        if (focused) this.focusKey(focused.dataset.key!);
        this.items.scrollTop = scroll;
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
        const base = this.deep ? view.chain[0]! : view.chain.at(-2) ?? view.chain[0]!;
        const parent = this.deep ? undefined : view.chain.at(-2);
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
            hasChildren: this.deep || base.id !== view.folder || (view.rows?.length ?? 1) > 0,
        };
        await this.branch(root, 0, fragment, view, version);
    }

    private async branch(row: Row, depth: number, target: DocumentFragment, view: TreeView, version: number): Promise<void> {
        if (version !== this.ticket) return;
        const base = (this.deep ? view.chain[0] : view.chain.at(-2) ?? view.chain[0])!.id;
        const opened = !this.collapsed.has(row.id) && (row.id === base || (!this.deep && row.id === view.folder) || this.expanded.has(row.id));
        const wrap = document.createElement("div");
        wrap.className = "notes-tree-entry";
        wrap.style.marginInlineStart = `${depth * 18}px`;
        if (row.kind === "folder" && row.hasChildren) {
            const toggle = button(opened ? "▾" : "▸", () => {
                if (depth === MAX_DEPTH && !this.deep) return this.owner.nav(row.id);
                this.flip(row.id, !opened);
            });
            toggle.title = `Toggle ${row.title}`;
            toggle.setAttribute("aria-label", `Toggle ${row.title}`);
            toggle.setAttribute("aria-expanded", String(opened));
            wrap.append(toggle);
        } else wrap.append(document.createElement("span"));
        const line = button(row.title, event => {
            if (row.id) {
                if (event.altKey || event.shiftKey) return this.mark(row.id, event.shiftKey);
                this.anchor = row.id;
            }
            this.clearMarks();
            if (this.deep && row.kind === "folder") {
                this.owner.select(row.id);
                this.flip(row.id, !opened);
            } else this.owner.open(row, event.metaKey || event.ctrlKey);
        }, "notes-tree-item");
        if (row.kind === "note") attachNoteDrag(line, row.id, this.desktop);
        else if (depth > 0) {
            line.draggable = true;
            line.addEventListener("dragstart", event => event.dataTransfer?.setData(FOLDER_DRAG, row.id));
        }
        line.dataset.kind = row.kind;
        line.dataset.key = row.id;
        line.dataset.parent = row.parent;
        line.title = row.title;
        line.setAttribute("aria-current", String(row.id === (view.selected ?? view.folder)));
        line.addEventListener("keydown", event => this.key(event, row, line));
        attachRowMenu({ row: line, title: row.title, container: this.host, items: () => this.owner.menu(row, line) });
        wrap.append(line);
        if (this.marked.has(row.id)) wrap.setAttribute("data-marked", "");
        target.append(wrap);
        if (row.kind !== "folder" || (depth >= MAX_DEPTH && !this.deep) || !opened) return;
        const children: readonly Row[] = !this.deep && row.id === view.folder && view.rows !== undefined
            ? view.rows
            : (await this.entries(row.id, this.shown.get(row.id) ?? PAGE_SIZE)).map(entry => ({ ...entry, parent: row.id }));
        const limit = this.shown.get(row.id) ?? PAGE_SIZE;
        for (const child of children.slice(0, limit)) await this.branch(child, depth + 1, target, view, version);
        if (children.length > limit) {
            const more = button(`Show more in ${row.title}`, () => {
                this.shown.set(row.id, limit + PAGE_SIZE);
                void this.render();
            });
            more.style.marginInlineStart = `${(depth + 1) * 18}px`;
            target.append(more);
        }
    }

    // One page past the limit is enough to know there is more.
    private async entries(folder: string, limit: number): Promise<Entry[]> {
        const all: Entry[] = [];
        while (all.length <= limit) {
            const page = await this.api.library<Entry[]>("entries", { folder, offset: all.length, pinned: true });
            all.push(...page.slice(0, PAGE_SIZE));
            if (page.length <= PAGE_SIZE) break;
        }
        return all;
    }

    private flip(id: string, open: boolean): void {
        if (open) this.addOpen(id);
        else this.addClosed(id);
        this.owner.foldersChanged();
        void this.render();
    }

    private key(event: KeyboardEvent, row: Row, line: HTMLElement): void {
        if (event.key === "F2" && row.id) {
            event.preventDefault();
            return this.owner.rename(row, line);
        }
        if ((event.key === "Delete" || event.key === "Backspace") && row.id) {
            event.preventDefault();
            return this.owner.remove(row);
        }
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
