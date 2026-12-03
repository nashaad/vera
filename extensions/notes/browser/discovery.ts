import { sortLabels } from "../discovery-sort.ts";
import type { NotesApi } from "./api.ts";
import { showContextMenu, type ContextMenuItem } from "./context-menu.ts";
import { Crumbs } from "./discovery-crumbs.ts";
import { divider } from "./discovery-divider.ts";
import { askName, button, text } from "./discovery-dom.ts";
import { FolderPage } from "./discovery-folder-page.ts";
import { ResultList } from "./discovery-list.ts";
import { moveRequest, pickMove, type MoveSubject } from "./discovery-move.ts";
import { DiscoveryParts } from "./discovery-parts.ts";
import { renameInline } from "./discovery-rename.ts";
import { SearchPalette } from "./discovery-search-palette.ts";
import { Tree } from "./discovery-tree.ts";
import {
    connectionError, PAGE_SIZE, ROOT_TITLE,
    type Entry, type FilterSet, type FolderRecord, type FolderStep, type Pin, type Row, type SavedSearch,
} from "./discovery-types.ts";

export interface DiscoveryActions {
    // Each resolves false when the open note could not be saved first, leaving it open.
    open(id: string, newTab?: boolean): Promise<boolean>;
    showFolder(page: HTMLElement): Promise<boolean>;
    create(folder: string): Promise<boolean>;
    rename(id: string, title: string): Promise<void>;
    error(error?: unknown): void;
}

interface State {
    readonly folder: string;
    readonly selected: string | undefined;
    readonly page: number;
}

interface Snapshot extends State {
    readonly scroll: number;
    readonly focus: string | undefined;
}

interface Restore {
    readonly scroll: number;
    readonly focus: string | undefined;
}

interface Undo {
    readonly subject: MoveSubject;
    readonly at: string;
}

const HISTORY_LIMIT = 80;
const ROOT: FolderStep = { id: "", title: ROOT_TITLE };

export class Discovery {
    readonly element = document.createElement("section");
    readonly newNote: HTMLButtonElement;
    readonly parts: DiscoveryParts;
    private readonly heading = document.createElement("h1");
    private readonly crumbs: Crumbs;
    private readonly search: HTMLButtonElement;
    private readonly sort = document.createElement("select");
    private readonly flat = document.createElement("input");
    private palette: SearchPalette | undefined;
    private readonly list: ResultList;
    private readonly tree: Tree;
    private readonly body = document.createElement("div");
    private readonly undo: HTMLButtonElement;
    private readonly notice = text("p", "", "notes-notice");
    private state: State = { folder: "", selected: undefined, page: 0 };
    private readonly history: Snapshot[] = [];
    private chain: readonly FolderStep[] = [ROOT];
    private rows: readonly Row[] = [];
    private folderRows: readonly Row[] | undefined;
    private folderPage: FolderPage | undefined;
    private lastMove: Undo | undefined;
    private pendingSort: string | undefined;
    private ticket = 0;
    private stopped = false;

    constructor(private readonly api: NotesApi, private readonly actions: DiscoveryActions, layout: HTMLElement) {
        this.element.className = "notes-discovery";
        this.element.id = "notes-discovery";
        this.parts = new DiscoveryParts(layout, this.element);
        this.crumbs = new Crumbs(() => void this.back());
        this.newNote = button("+", () => {
            const box = this.newNote.getBoundingClientRect();
            showContextMenu(this.element, box.left, box.bottom + 4, [
                { label: "New note", run: () => void this.createNote() },
                { label: "New folder", run: () => void this.createFolder() },
            ], () => this.newNote.focus());
        }, "notes-new-note");
        this.newNote.setAttribute("aria-label", "New");
        this.newNote.setAttribute("aria-haspopup", "menu");
        this.newNote.title = "New note or folder";
        const titled = document.createElement("div");
        titled.className = "discovery-heading";
        this.heading.textContent = ROOT_TITLE;
        this.search = button("", () => this.openSearch(), "notes-search-open");
        this.search.append(magnifier());
        this.search.setAttribute("aria-label", "Search notes");
        this.search.title = "Search notes";
        titled.append(this.crumbs.back, this.heading, this.search, this.parts.menu, this.newNote);
        this.list = new ResultList(this.element, {
            open: (row, newTab) => void this.openItem(row, newTab),
            menu: (row, node) => this.menu(row, node, "list"),
            page: (step, pressed) => void this.turn(step, pressed),
        });
        for (const [value, label] of Object.entries(sortLabels)) {
            if (value !== "relevance") this.sort.add(Object.assign(document.createElement("option"), { value, textContent: label }));
        }
        this.sort.addEventListener("change", () => {
            this.pendingSort = this.sort.value;
            this.change({ ...this.state, page: 0 });
        });
        this.flat.type = "checkbox";
        this.flat.addEventListener("change", () => this.change({ ...this.state, page: 0 }));
        this.parts.addOptions(this.sort, this.flat);
        this.undo = button("Undo move", () => void this.undoMove(), "notes-undo");
        this.undo.hidden = true;
        this.notice.setAttribute("role", "status");
        const head = document.createElement("div");
        head.className = "notes-discovery-head";
        head.append(titled, this.undo, this.notice);

        this.tree = new Tree(api, this.element, {
            view: () => ({ folder: this.state.folder, selected: this.state.selected, chain: this.chain, rows: this.folderRows, tags: [] }),
            open: (row, newTab) => { void this.openItem(row, newTab); },
            nav: folder => { void this.nav(folder); },
            tag: tag => { this.openSearch({ include: [tag] }); },
            pin: pin => { void this.openPin(pin); },
            menu: (row, node) => this.menu(row, node, "tree"),
            pinMenu: pin => [{ label: "Unpin", run: () => void this.unpin(pin) }],
            error: error => this.actions.error(error),
        });
        this.body.className = "notes-branchbody";
        this.body.append(this.tree.element, divider(this.body, "--notes-nav-width", "Resize collection tree", 32, 18, 65), this.list.element);
        this.element.append(head, this.body, this.list.paging);
    }

    start(): void {
        void this.draw();
    }

    stop(): void {
        this.stopped = true;
        this.ticket++;
        this.palette?.dialog.close();
        this.tree.stop();
        this.parts.stop();
    }

    refresh(): void {
        void this.draw();
    }

    // Follows a note opened from anywhere, so the list and tree mark it.
    markSelected(id: string | undefined): void {
        this.state = { ...this.state, selected: id };
        this.folderPage = undefined;
        this.list.markSelected(id);
        void this.tree.render();
    }

    private change(next: State): void {
        this.say("");
        this.state = next;
        void this.draw();
    }

    private async draw(restore?: Restore, pressed?: { readonly page: number }): Promise<boolean> {
        if (this.stopped) return false;
        const version = ++this.ticket;
        const state = this.state;
        const flat = this.flat.checked;
        const listFolders = state.page === 0 && !flat;
        const page = this.folderPage;
        let folderError: unknown;
        try {
            const [steps, result, folders, record] = await Promise.all([
                state.folder ? this.api.library<FolderStep[]>("path", { folder: state.folder }) : Promise.resolve([]),
                this.api.discover("", state.page * PAGE_SIZE, {
                    folder: state.folder,
                    descendants: flat,
                    saveSort: this.pendingSort,
                    paths: flat,
                }),
                listFolders
                    ? this.api.library<Entry[]>("folders", { folder: state.folder }).catch((error: unknown) => {
                        folderError = connectionError(error);
                        return [];
                    })
                    : Promise.resolve([]),
                page?.id && page.id === state.folder ? this.api.library<FolderRecord>("folder", { folder: page.id }) : Promise.resolve(undefined),
            ]);
            if (version !== this.ticket || this.stopped) return false;
            this.pendingSort = undefined;
            if (Object.hasOwn(sortLabels, result.sort) && result.sort !== "relevance") this.sort.value = result.sort;
            this.chain = [ROOT, ...steps.map(step => ({ id: step.id, title: step.title }))];
            const name = this.chain.at(-1)!.title;
            this.heading.textContent = name;
            this.crumbs.render(this.history.length > 0);
            const folderRows: Row[] = folders.slice(0, PAGE_SIZE).map(entry => ({ ...entry, kind: "folder", parent: state.folder }));
            const notes: Row[] = result.notes.map(note => ({
                id: note.id,
                title: note.title,
                kind: "note",
                parent: note.folder ?? "",
                snippet: note.snippet,
                path: note.path,
            }));
            this.rows = [...folderRows, ...notes];
            this.folderRows = flat ? undefined : this.rows;
            this.list.render({
                rows: this.rows,
                selected: state.selected,
                page: state.page,
                notes: notes.length,
                hasNext: result.nextOffset != null,
                empty: "Empty folder",
                paths: flat,
            }, restore?.scroll);
            if (restore?.focus !== undefined) this.list.focus(restore.focus);
            if (page !== undefined && page === this.folderPage && page.id === state.folder) {
                page.render({
                    title: record?.title ?? ROOT_TITLE,
                    introduction: record?.introduction ?? "",
                    contents: this.rows.filter(row => row.parent === page.id),
                });
            }
            this.actions.error(folderError);
        } catch (error) {
            if (version !== this.ticket || this.stopped) return false;
            this.list.stopLoading();
            if (pressed !== undefined) this.state = { ...this.state, page: pressed.page };
            this.actions.error(connectionError(error));
            return false;
        }
        await this.tree.render();
        return true;
    }

    private async turn(step: -1 | 1, pressed: HTMLButtonElement): Promise<void> {
        const page = this.state.page;
        this.state = { ...this.state, page: Math.max(0, page + step) };
        if (await this.draw(undefined, { page })) this.list.element.scrollTop = 0;
        else if (pressed.isConnected && !pressed.disabled && this.list.paging.contains(document.activeElement)) pressed.focus();
    }

    private snapshot(): Snapshot {
        return {
            ...this.state,
            scroll: this.list.element.scrollTop,
            focus: this.list.focused(),
        };
    }

    private remember(snapshot: Snapshot): void {
        this.history.push(snapshot);
        if (this.history.length > HISTORY_LIMIT) this.history.shift();
    }

    private async openItem(row: Row, newTab = false): Promise<void> {
        if (row.kind === "folder") return this.nav(row.id);
        const snapshot = this.snapshot();
        if (!await this.actions.open(row.id, newTab)) return;
        this.remember(snapshot);
        this.markSelected(row.id);
        this.crumbs.render(true);
    }

    private async nav(folder: string): Promise<void> {
        const snapshot = this.snapshot();
        const page = this.folderPageFor(folder);
        if (!await this.actions.showFolder(page.element)) return;
        this.remember(snapshot);
        this.folderPage = page;
        this.state = { folder, selected: undefined, page: 0 };
        this.tree.reset(folder);
        this.change(this.state);
    }

    private async back(): Promise<void> {
        const snapshot = this.history.at(-1);
        if (snapshot === undefined) return;
        const page = snapshot.selected === undefined ? this.folderPageFor(snapshot.folder) : undefined;
        const shown = page !== undefined ? this.actions.showFolder(page.element) : this.actions.open(snapshot.selected!);
        if (!await shown) return;
        this.history.pop();
        this.folderPage = page;
        this.tree.reset(snapshot.folder);
        this.say("");
        this.state = { folder: snapshot.folder, selected: snapshot.selected, page: snapshot.page };
        await this.draw({ scroll: snapshot.scroll, focus: snapshot.focus });
    }

    private folderPageFor(folder: string): FolderPage {
        const page = new FolderPage(folder, {
            rename: heading => this.renameNode({ id: folder, title: heading.textContent ?? "", kind: "folder", parent: this.chain.at(-2)?.id ?? "" }, heading, () => heading.focus()),
            intro: value => void this.api.library("intro", { folder, value }).catch((error: unknown) => this.actions.error(connectionError(error))),
            open: row => void this.openItem(row),
            move: () => this.move({ id: folder, title: this.chain.at(-1)?.title ?? "", kind: "folder", parent: this.chain.at(-2)?.id ?? "" }),
        });
        return page;
    }

    private menu(row: Row, node: HTMLElement, where: "list" | "tree"): readonly ContextMenuItem[] {
        if (!row.id && row.kind === "folder") return [];
        const refocus = where === "list" ? () => this.list.focus(row.id) : () => this.treeFocus(row.id);
        return [
            ...(row.kind === "folder" ? [] : [{ label: "Open in new tab", run: () => void this.openItem(row, true) }]),
            { label: "Pin", key: "P", run: () => void this.pin(row) },
            { label: "Rename", key: "R", run: () => this.renameNode(row, node, refocus) },
            { label: "Move to…", run: () => this.move(row) },
        ];
    }

    private treeFocus(id: string): void {
        for (const item of this.tree.element.querySelectorAll<HTMLElement>("[data-key]")) {
            if (item.dataset.key === id) item.focus({ preventScroll: true });
        }
    }

    private renameNode(row: Row, node: HTMLElement, refocus: () => void): void {
        renameInline({
            node,
            title: row.title,
            save: async title => {
                if (row.kind === "folder") await this.api.library("renameFolder", { folder: row.id, title });
                else await this.actions.rename(row.id, title);
            },
            error: error => this.actions.error(connectionError(error)),
            done: (saved, hadFocus) => {
                this.tree.settle();
                void (saved ? this.draw() : Promise.resolve(true)).then(() => {
                    if (hadFocus) refocus();
                });
            },
        });
    }

    private async pin(row: Row): Promise<void> {
        try {
            await this.api.library("pin", { id: row.id, title: row.title, kind: row.kind, value: row.id });
            this.say(`Pinned “${row.title}”.`);
            await this.tree.render();
        } catch (error) {
            this.actions.error(connectionError(error));
        }
    }

    private async unpin(pin: Pin): Promise<void> {
        try {
            await this.api.library("unpin", { id: pin.id });
            await this.tree.render();
        } catch (error) {
            this.actions.error(connectionError(error));
        }
    }

    private openSearch(filters?: FilterSet, saved?: SavedSearch, folder: FolderStep = this.chain.at(-1)!): void {
        this.palette?.dialog.close();
        const palette = new SearchPalette(this.api, {
            open: async id => {
                const snapshot = this.snapshot();
                if (!await this.actions.open(id, true)) return false;
                this.remember(snapshot);
                this.markSelected(id);
                this.crumbs.render(true);
                return true;
            },
            pinned: title => {
                this.say(`Pinned “${title}”.`);
                void this.tree.render();
            },
            error: error => this.actions.error(error),
            closed: () => {
                if (this.palette === palette) this.palette = undefined;
            },
        }, { folder, saved, filters });
        this.palette = palette;
        palette.show(this.element);
    }

    private async openPin(pin: Pin): Promise<void> {
        if (pin.kind === "folder") return this.nav(pin.id);
        if (pin.kind === "note") return this.openItem({ id: pin.id, title: pin.title, kind: "note", parent: "" });
        let saved: SavedSearch;
        try {
            saved = JSON.parse(pin.value) as SavedSearch;
        } catch {
            this.say("This saved search can no longer be read.");
            return;
        }
        let folder: FolderStep = ROOT;
        if (saved.folder) {
            try {
                folder = (await this.api.library<FolderStep[]>("path", { folder: saved.folder })).at(-1) ?? ROOT;
            } catch (error) {
                this.actions.error(connectionError(error));
                return;
            }
        }
        this.openSearch(undefined, saved, { id: folder.id, title: folder.title });
    }

    private move(row: Row): void {
        const subject: MoveSubject = { id: row.id, title: row.title, kind: row.kind, parent: row.parent };
        pickMove({
            api: this.api,
            host: this.element,
            subject,
            moved: destination => {
                this.lastMove = { subject, at: destination };
                this.undo.hidden = false;
                if (row.kind === "folder") void this.nav(destination);
                else void this.draw();
            },
            closed: () => {},
        });
    }

    private async undoMove(): Promise<void> {
        const last = this.lastMove;
        if (last === undefined) return;
        const call = moveRequest(last.subject, last.subject.parent, last.at);
        try {
            await this.api.library(call.action, call.options);
        } catch (error) {
            if (!(error instanceof Error) || !/moved elsewhere/.test(error.message)) {
                this.actions.error(connectionError(error));
                return;
            }
            this.say("Item moved again. Reopen it to see its current location.");
        }
        this.lastMove = undefined;
        this.undo.hidden = true;
        if (last.subject.kind === "folder") await this.nav(last.subject.parent);
        else await this.draw();
    }

    private async createNote(): Promise<void> {
        if (!await this.actions.create(this.state.folder)) return;
        this.change({ ...this.state, page: 0 });
    }

    private async createFolder(): Promise<void> {
        const title = await askName(this.element, "New folder name");
        if (title === null) return;
        try {
            const { id } = await this.api.library<{ id: string }>("createFolder", { folder: this.state.folder, title });
            await this.nav(id);
        } catch (error) {
            this.actions.error(connectionError(error));
        }
    }

    private say(message: string): void {
        this.notice.textContent = message;
    }
}

function magnifier(): SVGSVGElement {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "7");
    circle.setAttribute("cy", "7");
    circle.setAttribute("r", "4.25");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M10.25 10.25 13.5 13.5");
    svg.append(circle, path);
    return svg;
}
