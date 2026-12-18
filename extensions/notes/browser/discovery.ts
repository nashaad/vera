import { DEFAULT_DISCOVERY_LAYOUT, SHARE_LIMITS, WIDTH_LIMITS } from "../discovery-layout-values.ts";
import { sortLabels } from "../discovery-sort.ts";
import type { NotesApi } from "./api.ts";
import { showContextMenu, type ContextMenuItem } from "./context-menu.ts";
import { Crumbs } from "./discovery-crumbs.ts";
import { divider, type Divider } from "./discovery-divider.ts";
import { DiscoveryLayoutMemory } from "./discovery-layout-memory.ts";
import { askConfirm, askName, button, text } from "./discovery-dom.ts";
import { FolderPage } from "./discovery-folder-page.ts";
import { LibraryWatch } from "./library-watch.ts";
import { ResultList } from "./discovery-list.ts";
import { moveRequest, pickMove, type MoveSubject } from "./discovery-move.ts";
import { DiscoveryParts } from "./discovery-parts.ts";
import { renameInline } from "./discovery-rename.ts";
import { editTags } from "./discovery-tags.ts";
import { Tree } from "./discovery-tree.ts";
import type { Dropped } from "./discovery-tree.ts";
import type { NoteDragDesktop } from "./note-drag.ts";
import {
    connectionError, PAGE_SIZE, ROOT_TITLE,
    type Entry, type FolderRecord, type FolderStep, type Pin, type Row, type SavedSearch,
} from "./discovery-types.ts";

export interface DiscoveryActions {
    // Each resolves false when the open note could not be saved first, leaving it open.
    open(id: string, newTab?: boolean): Promise<boolean>;
    showFolder(folder: string, page: HTMLElement): Promise<boolean>;
    create(folder: string): Promise<boolean>;
    rename(id: string, title: string): Promise<void>;
    remove(kind: "note" | "folder", id: string): Promise<boolean>;
    error(error?: unknown): void;
    // Opens the desktop search on the Notes tab. False when no desktop is listening.
    search(query: string, options: Readonly<Record<string, string>>): boolean;
    pinsChanged(): void;
    home(): void;
    changed(): void;
    // Called when another window or the API changed the library; the page has already redrawn.
    libraryChanged(): void;
    sessionChanged(): void;
    // The folder a new note from the header or the shortcut goes to: the active note's, or root.
    activeFolder(): Promise<string>;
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

const NOTICE_MS = 5000;

export class Discovery {
    readonly element = document.createElement("section");
    readonly newNote: HTMLButtonElement;
    readonly parts: DiscoveryParts;
    // Sets the Discovery width in pixels, the tree-only or the tree-and-list width by view.
    readonly widthGrip: Divider;
    private readonly bodyGrip: Divider;
    private readonly layoutMemory: DiscoveryLayoutMemory;
    private shownView: string | undefined;
    private readonly heading = document.createElement("h1");
    private readonly crumbs: Crumbs;
    private readonly search: HTMLButtonElement;
    private readonly sort = document.createElement("select");
    private readonly flat = document.createElement("input");
    private readonly list: ResultList;
    private readonly tree: Tree;
    private readonly watch: LibraryWatch;
    private readonly body = document.createElement("div");
    private readonly undo: HTMLButtonElement;
    private readonly notice = text("p", "", "notes-notice");
    private state: State = { folder: "", selected: undefined, page: 0 };
    private readonly history: Snapshot[] = [];
    private chain: readonly FolderStep[] = [ROOT];
    private rows: readonly Row[] = [];
    private folderRows: readonly Row[] | undefined;
    private folderPage: FolderPage | undefined;
    private lastMove: Undo[] | undefined;
    private pendingSort: string | undefined;
    private ticket = 0;
    private stopped = false;
    private restoreExpansion: { readonly expanded: readonly string[]; readonly collapsed: readonly string[] } | undefined;

    constructor(private readonly api: NotesApi, private readonly actions: DiscoveryActions, layout: HTMLElement, private readonly desktop: NoteDragDesktop) {
        this.element.className = "notes-discovery";
        this.element.id = "notes-discovery";
        this.parts = new DiscoveryParts(layout, this.element);
        this.layoutMemory = new DiscoveryLayoutMemory(api, error => this.actions.error(connectionError(error)));
        this.widthGrip = divider({
            container: layout,
            property: "--notes-browse-width",
            label: "Resize Discovery",
            unit: "px",
            initial: DEFAULT_DISCOVERY_LAYOUT.treeWidth,
            ...WIDTH_LIMITS,
            changed: value => this.widthChanged(value),
        });
        this.bodyGrip = divider({
            container: this.body,
            property: "--notes-nav-width",
            label: "Resize collection tree",
            unit: "%",
            initial: DEFAULT_DISCOVERY_LAYOUT.treeShare,
            ...SHARE_LIMITS,
            changed: value => this.layoutMemory.update({ treeShare: value }),
        });
        this.crumbs = new Crumbs(() => void this.back());
        this.newNote = button("+", () => {
            const box = this.newNote.getBoundingClientRect();
            showContextMenu(this.element, box.left, box.bottom + 4, [
                { label: "New note", run: () => void this.createNoteHere() },
                { label: "New folder", run: () => void this.createFolder() },
            ], () => this.newNote.focus());
        }, "notes-new-note");
        this.newNote.setAttribute("aria-label", "New");
        this.newNote.setAttribute("aria-haspopup", "menu");
        this.newNote.title = "New note or folder";
        const titled = document.createElement("div");
        titled.className = "discovery-heading";
        this.heading.textContent = ROOT_TITLE;
        this.search = button("", () => this.openSearch(""), "notes-search-open");
        this.search.append(magnifier());
        this.search.setAttribute("aria-label", "Search notes");
        this.search.title = "Search notes";
        titled.append(this.crumbs.back, this.heading, this.search, this.parts.menu, this.newNote);
        this.list = new ResultList(this.element, {
            open: (row, newTab) => void this.openItem(row, newTab),
            rename: (row, node) => this.renameNode(row, node, () => this.list.focus(row.id)),
            menu: (row, node) => this.menu(row, node, "list"),
            page: (step, pressed) => void this.turn(step, pressed),
        }, this.desktop);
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
            select: folder => this.select(folder),
            tag: tag => { this.openSearch("", { tag }); },
            pin: pin => { void this.openPin(pin); },
            menu: (row, node) => this.menu(row, node, "tree"),
            pinMenu: pin => [{ label: "Unpin", run: () => void this.unpin(pin) }],
            rename: (row, node) => this.renameNode(row, node, () => this.treeFocus(row.id)),
            foldersChanged: () => this.actions.sessionChanged(),
            home: () => this.actions.home(),
            drop: (items, folder) => { void this.dropItems(items, folder); },
            remove: row => void this.deleteRows(this.tree.selection(row.id) ?? [row]),
            error: error => this.actions.error(error),
        }, this.desktop);
        this.parts.onShape = treeOnly => {
            this.tree.setDeep(treeOnly);
            if (treeOnly && this.restoreExpansion) {
                this.tree.restoreFolders(this.restoreExpansion.expanded, this.restoreExpansion.collapsed);
                void this.tree.render();
            }
            this.showLayout(treeOnly);
        };
        this.parts.onChoose = view => {
            this.layoutMemory.touch();
            this.shownView = view;
            void this.api.setNotesView(view).catch((error: unknown) => this.actions.error(connectionError(error)));
        };
        this.parts.onPart = (part, shown) => {
            this.layoutMemory.update(part === "tree" ? { showTree: shown } : { showList: shown });
        };
        this.parts.onArrange = arrange => this.layoutMemory.update({ arrange });
        this.readSavedLayout();
        this.watch = new LibraryWatch(api, this.element, () => this.libraryChanged());
        this.body.className = "notes-branchbody";
        this.body.append(this.tree.element, this.bodyGrip.element, this.list.element);
        this.element.append(head, this.body, this.list.paging);
    }

    start(): void {
        void this.draw();
    }

    stop(): void {
        this.stopped = true;
        this.ticket++;
        clearTimeout(this.noticeTimer);
        this.watch.stop();
        this.tree.stop();
        this.parts.stop();
        this.layoutMemory.stop();
    }

    // The server holds the view, the layout and their defaults. Another Notes pane or the app's Settings page can change them while this one is hidden.
    readSavedLayout(): void {
        const since = this.layoutMemory.version;
        const view = this.api.notesView().catch(() => undefined);
        const layout = this.api.discoveryLayout().catch(() => undefined);
        void Promise.all([view, layout]).then(([savedView, savedLayout]) => {
            if (this.stopped || this.layoutMemory.changedSince(since)) return;
            if (savedLayout !== undefined) this.layoutMemory.adopt(savedLayout);
            if (savedView !== undefined && savedView !== this.shownView) {
                this.shownView = savedView;
                this.parts.setView(savedView);
            }
            this.showLayout(this.element.classList.contains("tree-only"));
        });
    }

    // Puts the saved width, tree share, parts and Layout on screen. A single tree keeps both parts shown.
    private showLayout(treeOnly: boolean): void {
        const saved = this.layoutMemory.current;
        this.widthGrip.set(treeOnly ? saved.treeWidth : saved.splitWidth);
        this.bodyGrip.set(saved.treeShare);
        this.parts.showLayout(saved, treeOnly);
    }

    private widthChanged(value: number): void {
        const width = Math.round(value);
        this.layoutMemory.update(this.element.classList.contains("tree-only") ? { treeWidth: width } : { splitWidth: width });
    }

    private libraryChanged(): void {
        if (this.stopped) return;
        void this.draw(this.snapshot());
        this.actions.libraryChanged();
    }

    refresh(): void {
        void this.draw();
    }

    // Follows a note opened from anywhere, so the list and tree mark it.
    markHome(shown: boolean): void {
        this.tree.markHome(shown);
    }

    // Called when a note's tags change anywhere, so the Tags tab lists the current counts.
    tagsChanged(): void {
        void this.tree.render();
    }

    markSelected(id: string | undefined): void {
        this.state = { ...this.state, selected: id };
        this.folderPage = undefined;
        this.list.markSelected(id);
        void this.tree.render();
    }

    private change(next: State): void {
        this.say("");
        this.state = next;
        this.actions.sessionChanged();
        void this.draw();
    }

    sessionState(): { readonly folder: string; readonly expanded: readonly string[]; readonly collapsed: readonly string[] } {
        return { folder: this.state.folder, ...this.tree.snapshotFolders() };
    }

    restoreSession(folder: string, expanded: readonly string[], collapsed: readonly string[]): void {
        if (this.stopped) return;
        this.restoreExpansion = { expanded, collapsed };
        this.tree.reset(folder);
        this.tree.restoreFolders(expanded, collapsed);
        this.state = { ...this.state, folder, page: 0 };
        this.say("");
        void this.draw().then(() => {
            if (!this.stopped) this.tree.scrollTo(this.state.selected ?? this.state.folder);
        });
    }

    async revealNote(id: string): Promise<void> {
        if (this.stopped || !id) return;
        let steps: FolderStep[];
        try {
            steps = await this.api.library<FolderStep[]>("notePath", { id });
        } catch {
            return;
        }
        if (this.stopped) return;
        const folder = steps.at(-1)?.id ?? "";
        if (this.state.folder !== folder) {
            this.folderPage = undefined;
            this.tree.reset(folder);
            this.state = { ...this.state, folder, page: 0 };
        }
        this.tree.revealFolders(steps.map(step => step.id));
        this.actions.sessionChanged();
        await this.draw();
        this.tree.scrollTo(id);
    }

    createNoteHere(): void {
        this.actions.activeFolder().then(
            folder => this.createNote(folder),
            error => this.actions.error(connectionError(error)),
        ).catch(() => {});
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
                    pinned: true,
                }),
                listFolders
                    ? this.api.library<Entry[]>("folders", { folder: state.folder, pinned: true }).catch((error: unknown) => {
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
                pinned: note.pinned,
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
        if (row.kind === "folder") { await this.nav(row.id); return; }
        const snapshot = this.snapshot();
        if (!await this.actions.open(row.id, newTab)) return;
        this.remember(snapshot);
        this.markSelected(row.id);
        this.crumbs.render(true);
    }

    showFolder(folder: string): Promise<boolean> {
        return this.nav(folder);
    }

    private async nav(folder: string): Promise<boolean> {
        const snapshot = this.snapshot();
        const page = this.folderPageFor(folder);
        if (!await this.actions.showFolder(folder, page.element)) return false;
        this.remember(snapshot);
        this.folderPage = page;
        this.state = { folder, selected: undefined, page: 0 };
        this.tree.reset(folder);
        this.change(this.state);
        return true;
    }

    // With no note open, the header, the highlighted row and + all point at the root.
    showRoot(): void {
        if (this.stopped || (this.state.folder === "" && this.state.selected === undefined)) return;
        this.folderPage = undefined;
        this.tree.reset("");
        this.state = { folder: "", selected: undefined, page: 0 };
        this.change(this.state);
    }

    // Moves the heading and + to a folder without opening its page.
    private select(folder: string): void {
        this.state = { folder, selected: undefined, page: 0 };
        this.change(this.state);
    }

    private async back(): Promise<void> {
        const snapshot = this.history.at(-1);
        if (snapshot === undefined) return;
        const page = snapshot.selected === undefined ? this.folderPageFor(snapshot.folder) : undefined;
        const shown = page !== undefined ? this.actions.showFolder(snapshot.folder, page.element) : this.actions.open(snapshot.selected!);
        if (!await shown) return;
        this.history.pop();
        this.folderPage = page;
        this.tree.reset(snapshot.folder);
        this.say("");
        this.state = { folder: snapshot.folder, selected: snapshot.selected, page: snapshot.page };
        this.actions.sessionChanged();
        await this.draw({ scroll: snapshot.scroll, focus: snapshot.focus });
    }

    private folderPageFor(folder: string): FolderPage {
        const page = new FolderPage(folder, {
            rename: heading => this.renameNode({ id: folder, title: heading.textContent ?? "", kind: "folder", parent: this.chain.at(-2)?.id ?? "" }, heading, () => heading.focus()),
            intro: value => void this.api.library("intro", { folder, value }).catch((error: unknown) => this.actions.error(connectionError(error))),
            open: row => void this.openItem(row),
            move: () => this.move({ id: folder, title: this.chain.at(-1)?.title ?? "", kind: "folder", parent: this.chain.at(-2)?.id ?? "" }),
        }, this.desktop);
        return page;
    }

    private menu(row: Row, node: HTMLElement, where: "list" | "tree"): readonly ContextMenuItem[] {
        const creating: ContextMenuItem[] = row.kind === "folder" ? [
            { label: "New note", run: () => void this.createNote(row.id) },
            { label: "New folder", run: () => void this.createFolder(row.id) },
        ] : [];
        if (!row.id && row.kind === "folder") return creating;
        const many = where === "tree" ? this.tree.selection(row.id) : undefined;
        if (many) return [
            { label: `Move ${many.length} items to…`, run: () => this.move(many[0]!, many.slice(1)) },
            { label: `Delete ${many.length} items`, run: () => void this.deleteRows(many) },
        ];
        const refocus = where === "list" ? () => this.list.focus(row.id) : () => this.treeFocus(row.id);
        const pinItem: ContextMenuItem = row.pinned
            ? { label: "Unpin", key: "P", run: () => void this.unpin({ id: row.id, title: row.title, kind: row.kind, value: row.id, snippet: "" }) }
            : { label: "Pin", key: "P", run: () => void this.pin(row) };
        return [
            ...creating,
            ...(row.kind === "folder" ? [] : [{ label: "Open in new tab", run: () => void this.openItem(row, true) }]),
            // A single tree only opens and closes folders on click, so the page is reached here.
            ...(row.kind === "folder" && this.element.classList.contains("tree-only") ? [{ label: "Open folder page", run: () => void this.nav(row.id) }] : []),
            pinItem,
            { label: "Rename", key: "R", run: () => this.renameNode(row, node, refocus) },
            { label: "Move to…", run: () => this.move(row) },
            ...(row.kind === "note" ? [{ label: "Tags…", run: () => this.openTags(row) }] : []),
            { label: "Delete", run: () => void this.deleteRows([row]) },
        ];
    }

    private openTags(row: Row): void {
        editTags(this.element, this.api, { id: row.id, title: row.title }, () => this.tagsChanged());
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
                if (saved) this.actions.changed();
                void (saved ? this.draw() : Promise.resolve(true)).then(() => {
                    if (hadFocus) refocus();
                });
            },
        });
    }

    private async deleteRows(rows: readonly Row[]): Promise<void> {
        const one = rows.length === 1 ? rows[0]! : undefined;
        const inside = rows.some(row => row.kind === "folder") ? " and everything in them" : "";
        const question = !one ? `Delete ${rows.length} items${inside}?`
            : one.kind === "folder" ? `Delete “${one.title}” and everything in it?` : `Delete “${one.title}”?`;
        if (!await askConfirm(this.element, question, "A Markdown copy goes to the Notes .trash folder.", "Delete")) return;
        let failure: unknown;
        let removed = false;
        try {
            let leave: string | undefined;
            for (const row of rows) {
                const open = row.kind === "folder" && this.chain.some(step => step.id === row.id);
                if (!await this.actions.remove(row.kind === "folder" ? "folder" : "note", row.id)) break;
                removed = true;
                if (open) leave = row.parent;
            }
            if (leave !== undefined) await this.nav(leave);
        } catch (error) {
            failure = connectionError(error);
        }
        if (removed) this.actions.changed();
        const drew = await this.draw();
        if (failure && drew && !this.stopped) this.actions.error(failure);
    }

    private async pin(row: Row): Promise<void> {
        try {
            await this.api.library("pin", { id: row.id, title: row.title, kind: row.kind, value: row.id });
            this.say(`Pinned “${row.title}”.`);
            this.actions.pinsChanged();
            await this.draw();
        } catch (error) {
            this.actions.error(connectionError(error));
        }
    }

    async unpin(pin: Pin): Promise<void> {
        try {
            await this.api.library("unpin", { id: pin.id });
            this.actions.pinsChanged();
            await this.draw();
        } catch (error) {
            this.actions.error(connectionError(error));
        }
    }

    private openSearch(query: string, options: Readonly<Record<string, string>> = {}): void {
        if (!this.actions.search(query, options)) this.say("Search opens in Vera Desktop.");
    }

    async openPin(pin: Pin): Promise<void> {
        if (pin.kind === "folder") { await this.nav(pin.id); return; }
        if (pin.kind === "note") return this.openItem({ id: pin.id, title: pin.title, kind: "note", parent: "" });
        let saved: SavedSearch;
        try {
            saved = JSON.parse(pin.value) as SavedSearch;
        } catch {
            this.say("This saved search can no longer be read.");
            return;
        }
        const options: Record<string, string> = {};
        if (saved.sort) options.sort = saved.sort;
        this.openSearch(typeof saved.query === "string" ? saved.query : "", options);
    }

    private move(row: Row, others: readonly Row[] = []): void {
        const of = ({ id, title, kind, parent }: Row): MoveSubject => ({ id, title, kind, parent });
        const subject = of(row);
        const rest = others.map(of);
        pickMove({
            api: this.api,
            host: this.element,
            subject,
            others: rest,
            moved: destination => {
                this.lastMove = [subject, ...rest].filter(each => each.parent !== destination).map(each => ({ subject: each, at: destination }));
                this.undo.hidden = false;
                this.actions.changed();
                if (row.kind === "folder") void this.nav(destination);
                else void this.draw();
            },
            closed: () => {},
        });
    }

    private async dropItems(items: readonly Dropped[], folder: string): Promise<void> {
        // A new drop replaces the failure of the last one at once.
        this.actions.error();
        const moved: Undo[] = [];
        let failure: unknown;
        try {
            for (const { id, kind, from } of items) {
                const subject = { id, kind, title: "", parent: from ?? "" };
                // Only a note can lack a tree row, and then its old folder is unknown.
                const call = from === undefined ? { action: "moveNote", options: { id, folder } } : moveRequest(subject, folder, from);
                await this.api.library(call.action, call.options);
                if (from !== undefined) moved.push({ subject, at: folder });
            }
        } catch (error) {
            failure = connectionError(error);
        }
        if (moved.length) {
            this.lastMove = moved;
            this.undo.hidden = false;
            this.actions.changed();
        }
        const drew = await this.draw();
        if (failure && drew && !this.stopped) this.actions.error(failure);
    }

    private async undoMove(): Promise<void> {
        const moves = this.lastMove;
        if (moves === undefined) return;
        for (const move of moves) {
            const call = moveRequest(move.subject, move.subject.parent, move.at);
            try {
                await this.api.library(call.action, call.options);
            } catch (error) {
                if (!(error instanceof Error) || !/moved elsewhere/.test(error.message)) {
                    this.actions.error(connectionError(error));
                    return;
                }
                this.say("Item moved again. Reopen it to see its current location.");
            }
        }
        this.lastMove = undefined;
        this.undo.hidden = true;
        this.actions.changed();
        const folder = moves.find(move => move.subject.kind === "folder");
        if (folder) await this.nav(folder.subject.parent);
        else await this.draw();
    }

    private async createNote(folder = this.state.folder): Promise<void> {
        if (!await this.actions.create(folder)) return;
        if (folder !== this.state.folder) {
            this.tree.reset(folder);
            this.state = { ...this.state, folder, page: 0 };
        }
        this.say("");
        this.tree.revealFolders([...this.chain.map(step => step.id), folder]);
        this.actions.sessionChanged();
        await this.draw();
    }

    private async createFolder(folder = this.state.folder): Promise<void> {
        const title = await askName(this.element, "New folder name");
        if (title === null) return;
        try {
            const { id } = await this.api.library<{ id: string }>("createFolder", { folder, title });
            this.tree.revealFolders([...this.chain.map(step => step.id), folder]);
            await this.nav(id);
            this.tree.revealFolders([id]);
        } catch (error) {
            this.actions.error(connectionError(error));
        }
    }

    private noticeTimer: ReturnType<typeof setTimeout> | undefined;

    // A notice clears itself so it does not outstay the moment it reports.
    private say(message: string): void {
        clearTimeout(this.noticeTimer);
        this.notice.textContent = message;
        if (message !== "") this.noticeTimer = setTimeout(() => { this.notice.textContent = ""; }, NOTICE_MS);
    }

    announce(message: string): void {
        this.say(message);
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
