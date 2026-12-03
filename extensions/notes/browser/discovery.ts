import { SEARCH_LIMIT_MESSAGE, searchWords } from "../search-query.ts";
import type { NotesApi } from "./api.ts";
import type { ContextMenuItem } from "./context-menu.ts";
import { Crumbs } from "./discovery-crumbs.ts";
import { divider } from "./discovery-divider.ts";
import { askName, button, text } from "./discovery-dom.ts";
import { FolderPage } from "./discovery-folder-page.ts";
import { ResultList } from "./discovery-list.ts";
import { moveRequest, pickMove, type MoveSubject } from "./discovery-move.ts";
import { SearchOptions } from "./discovery-options.ts";
import { DiscoveryParts } from "./discovery-parts.ts";
import { parseQuery } from "./discovery-query-syntax.ts";
import { renameInline } from "./discovery-rename.ts";
import { SearchBar } from "./discovery-search-bar.ts";
import { Tree } from "./discovery-tree.ts";
import { addFilter, removeFilter } from "./discovery-filters.ts";
import {
    connectionError, hasFilters, PAGE_SIZE, queryFilters, ROOT_TITLE,
    type Entry, type FilterKind, type FilterSet, type FolderRecord, type FolderStep, type Pin, type Row, type SavedSearch, type SearchMethod,
} from "./discovery-types.ts";

export interface DiscoveryActions {
    // Each resolves false when the open note could not be saved first, leaving it open.
    open(id: string): Promise<boolean>;
    showFolder(page: HTMLElement): Promise<boolean>;
    create(folder: string): Promise<boolean>;
    rename(id: string, title: string): Promise<void>;
    error(error?: unknown): void;
}

interface State {
    readonly folder: string;
    readonly selected: string | undefined;
    readonly query: string;
    readonly page: number;
    readonly filters: FilterSet;
    readonly sort?: string;
}

interface Snapshot extends State {
    readonly method: SearchMethod;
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
const SEARCH_DELAY = 250;
const ROOT: FolderStep = { id: "", title: ROOT_TITLE };

export class Discovery {
    readonly element = document.createElement("section");
    readonly newNote: HTMLButtonElement;
    readonly parts: DiscoveryParts;
    private readonly heading = document.createElement("h1");
    private readonly crumbs: Crumbs;
    private readonly bar: SearchBar;
    private readonly options: SearchOptions;
    private readonly list: ResultList;
    private readonly tree: Tree;
    private readonly undo: HTMLButtonElement;
    private readonly notice = text("p", "", "notes-notice");
    private readonly filterError = text("p", "", "notes-filter-error");
    private state: State = { folder: "", selected: undefined, query: "", page: 0, filters: {} };
    private readonly history: Snapshot[] = [];
    private chain: readonly FolderStep[] = [ROOT];
    private rows: readonly Row[] = [];
    private folderRows: readonly Row[] | undefined;
    private folderPage: FolderPage | undefined;
    private lastMove: Undo | undefined;
    private refused: string | undefined;
    private pendingSort: string | undefined;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private ticket = 0;
    private stopped = false;

    constructor(private readonly api: NotesApi, private readonly actions: DiscoveryActions, layout: HTMLElement) {
        this.element.className = "notes-discovery";
        this.element.id = "notes-discovery";
        this.parts = new DiscoveryParts(layout, this.element);
        const strip = document.createElement("div");
        strip.className = "notes-strip";
        strip.append(this.parts.menu);

        this.crumbs = new Crumbs(() => void this.back(), folder => void this.nav(folder));
        this.newNote = button("New note", () => void this.createNote(), "notes-new-note");
        const newFolder = button("New folder", () => void this.createFolder());
        const create = document.createElement("div");
        create.className = "create-actions";
        create.append(this.newNote, newFolder);
        const titled = document.createElement("div");
        titled.className = "discovery-heading";
        this.heading.textContent = ROOT_TITLE;
        titled.append(this.heading, create);
        this.bar = new SearchBar({
            query: raw => this.typed(raw),
            method: raw => this.change({ ...this.state, query: raw, page: 0 }),
            addFilter: (kind, value) => this.filter(kind, value),
            removeFilter: (kind, value) => this.change({ ...this.state, filters: removeFilter(this.state.filters, kind, value), page: 0 }),
        });
        this.list = new ResultList(this.element, {
            open: row => void this.openItem(row),
            menu: (row, node) => this.menu(row, node, "list"),
            page: (step, pressed) => void this.turn(step, pressed),
        });
        this.options = new SearchOptions(this.list.element, {
            sort: value => {
                this.pendingSort = value;
                this.change({ ...this.state, sort: undefined, page: 0 });
            },
            flat: () => this.change({ ...this.state, page: 0 }),
            pin: () => void this.pinSearch(),
        });
        this.undo = button("Undo move", () => void this.undoMove(), "notes-undo");
        this.undo.hidden = true;
        this.notice.setAttribute("role", "status");
        this.filterError.setAttribute("role", "status");
        const head = document.createElement("div");
        head.className = "notes-discovery-head";
        head.append(this.crumbs.element, titled, this.bar.element, this.bar.chips, this.options.element, this.undo, this.notice, this.filterError);

        this.tree = new Tree(api, this.element, {
            view: () => ({ folder: this.state.folder, selected: this.state.selected, chain: this.chain, rows: this.folderRows, tags: this.state.filters.include ?? [] }),
            open: row => void this.openItem(row),
            nav: folder => void this.nav(folder),
            tag: tag => void this.filter("include", tag),
            pin: pin => void this.openPin(pin),
            menu: (row, node) => this.menu(row, node, "tree"),
            pinMenu: pin => [{ label: "Unpin", run: () => void this.unpin(pin) }],
            error: error => this.actions.error(error),
        });
        const body = document.createElement("div");
        body.className = "notes-branchbody";
        body.append(this.tree.element, divider(body, "--notes-nav-width", "Resize collection tree", 32, 18, 65), this.list.element);
        this.element.append(strip, head, body, this.list.paging, this.bar.picker);
    }

    start(): void {
        void this.draw();
    }

    stop(): void {
        this.stopped = true;
        this.ticket++;
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.tree.stop();
        this.bar.dispose();
        this.parts.stop();
    }

    // Redraws in place, unless a typed search is about to.
    refresh(): void {
        if (this.timer === undefined) void this.draw();
    }

    // Follows a note opened from anywhere, so the list and tree mark it.
    markSelected(id: string): void {
        this.state = { ...this.state, selected: id };
        this.folderPage = undefined;
        this.list.markSelected(id);
        void this.tree.render();
    }

    private typed(raw: string): void {
        this.say("");
        this.refused = undefined;
        this.state = { ...this.state, query: raw, page: 0 };
        this.ticket++;
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = undefined;
        const parsed = parseQuery(raw);
        if (parsed.error || this.overLimit(parsed.text, parsed.title)) {
            void this.draw();
            return;
        }
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.draw();
        }, SEARCH_DELAY);
    }

    private change(next: State): void {
        this.say("");
        this.refused = undefined;
        this.state = next;
        void this.draw();
    }

    private overLimit(words: string, title: string): boolean {
        return searchWords(words) === undefined || searchWords(title) === undefined;
    }

    private async draw(restore?: Restore, pressed?: { readonly page: number }): Promise<boolean> {
        if (this.stopped) return false;
        const version = ++this.ticket;
        const state = this.state;
        const parsed = parseQuery(state.query);
        const searching = Boolean(parsed.text || parsed.title) || hasFilters(state.filters);
        this.bar.sync(parsed);
        this.bar.renderChips(state.filters);
        this.options.describe(parsed, searching);
        this.filterError.textContent = parsed.error;
        if (parsed.error) {
            this.list.clear();
            return false;
        }
        if (this.refused === state.query || this.overLimit(parsed.text, parsed.title)) {
            this.list.refuse(SEARCH_LIMIT_MESSAGE);
            return false;
        }
        const flat = this.options.flat.checked;
        const here = parsed.scope === "here";
        const folder = searching ? (here ? state.folder : undefined) : state.folder;
        const listFolders = !searching && state.page === 0 && !flat;
        const page = this.folderPage;
        let folderError: unknown;
        try {
            const [steps, result, folders, record] = await Promise.all([
                state.folder ? this.api.library<FolderStep[]>("path", { folder: state.folder }) : Promise.resolve([]),
                this.api.discover(parsed.text, state.page * PAGE_SIZE, {
                    folder,
                    descendants: searching ? here : flat,
                    title: parsed.title || undefined,
                    field: parsed.bodyOnly ? "text" : "any",
                    method: this.bar.searchMethod,
                    sort: state.sort,
                    saveSort: this.pendingSort,
                    paths: searching && !here,
                    filters: queryFilters(state.filters),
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
            if (result.sort) this.options.sort.value = result.sort;
            this.chain = [ROOT, ...steps.map(step => ({ id: step.id, title: step.title }))];
            const name = this.chain.at(-1)!.title;
            this.heading.textContent = name;
            this.bar.setPlaceholder(name);
            this.crumbs.render(this.chain, this.history.length > 0);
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
            this.folderRows = searching || flat ? undefined : this.rows;
            this.list.render({
                rows: this.rows,
                selected: state.selected,
                page: state.page,
                notes: notes.length,
                hasNext: result.nextOffset != null,
                empty: searching ? "No matching notes" : "Empty folder",
                paths: searching && !here,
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
            if (error instanceof Error && error.message === SEARCH_LIMIT_MESSAGE) {
                this.refused = state.query;
                this.list.refuse(SEARCH_LIMIT_MESSAGE);
            } else this.actions.error(connectionError(error));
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
            method: this.bar.searchMethod,
            scroll: this.list.element.scrollTop,
            focus: this.list.focused(),
        };
    }

    private remember(snapshot: Snapshot): void {
        this.history.push(snapshot);
        if (this.history.length > HISTORY_LIMIT) this.history.shift();
    }

    private async openItem(row: Row): Promise<void> {
        if (row.kind === "folder") return this.nav(row.id);
        const snapshot = this.snapshot();
        if (!await this.actions.open(row.id)) return;
        this.remember(snapshot);
        this.markSelected(row.id);
        this.crumbs.render(this.chain, true);
    }

    private async nav(folder: string): Promise<void> {
        const snapshot = this.snapshot();
        const page = this.folderPageFor(folder);
        if (!await this.actions.showFolder(page.element)) return;
        this.remember(snapshot);
        this.folderPage = page;
        this.state = { folder, selected: undefined, query: "", page: 0, filters: {} };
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
        this.bar.show(snapshot.query, snapshot.method);
        this.tree.reset(snapshot.folder);
        this.say("");
        this.refused = undefined;
        this.state = { folder: snapshot.folder, selected: snapshot.selected, query: snapshot.query, page: snapshot.page, filters: snapshot.filters, sort: snapshot.sort };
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

    private async pinSearch(): Promise<void> {
        const title = await askName(this.element, "Name this search", this.state.query);
        if (title === null) return;
        const saved: SavedSearch = {
            folder: this.state.folder,
            query: this.state.query,
            filters: this.state.filters,
            method: this.bar.searchMethod,
            sort: this.options.sort.value,
        };
        try {
            await this.api.library("pin", { kind: "search", id: crypto.randomUUID(), title, value: JSON.stringify(saved) });
            this.say(`Pinned “${title}”.`);
            await this.tree.render();
        } catch (error) {
            this.actions.error(connectionError(error));
        }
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
        this.remember(this.snapshot());
        this.bar.show(saved.query, saved.method);
        this.change({ ...this.state, folder: saved.folder, query: saved.query, filters: saved.filters ?? {}, page: 0, sort: saved.sort });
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
        this.bar.show("");
        this.change({ ...this.state, query: "", page: 0 });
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

    private filter(kind: FilterKind, value: string): boolean {
        const result = addFilter(this.state.filters, kind, value);
        if (result === undefined) return false;
        if (typeof result === "string") {
            this.say(result);
            return false;
        }
        this.change({ ...this.state, filters: result, page: 0 });
        return true;
    }

    private say(message: string): void {
        this.notice.textContent = message;
    }
}
