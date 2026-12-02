import type { NotesApi } from "./api.ts";

interface Filters {
    include?: string[];
    exclude?: string[];
    modifiedFrom?: number;
    modifiedBefore?: number;
    minBytes?: number;
    maxBytes?: number;
}
interface Entry {
    id: string;
    title: string;
    total?: number;
    kind?: string;
    value?: string;
    parent?: string;
    introduction?: string;
}
interface SavedSearch {
    folder: string;
    local: boolean;
    flat: boolean;
    filters: Filters;
    query: string;
    field: string;
    method: string;
    sort: string;
}
interface Actions {
    refresh(): void;
    showFolder(element: HTMLElement, title: string): Promise<boolean>;
    open(id: string): Promise<void>;

    error(e: unknown): void;
    capture(): { query: string; field: string; method: string; sort: string };
    restore(search: Pick<SavedSearch, "query" | "field" | "method" | "sort">): void;
}
function select(label: string, options: string[]): HTMLSelectElement {
    const el = document.createElement("select");
    el.setAttribute("aria-label", label);
    for (const option of options)
        el.add(Object.assign(document.createElement("option"), { textContent: option, value: option }));
    return el;
}

export class Discovery {
    readonly nav = document.createElement("nav");
    readonly secondary = document.createElement("div");
    readonly bar = document.createElement("div");
    readonly chips = document.createElement("div");
    readonly scope = select("Search scope", ["All folders", "This folder"]);
    private readonly view = select("Navigation", ["Folders", "Tags", "Pinned"]);
    private readonly entries = document.createElement("div");
    private readonly flat = document.createElement("input");
    private filters: Filters = {};
    folder = "";
    private children: Entry[] = [];
    appendFolderResults(list: HTMLElement, query: string): boolean {
        if (query.trim() || Object.keys(this.filters).length || this.view.value !== "Folders" || this.flat.checked) return false;
        for (const entry of this.children) {
            const button = this.makeButton("▸ " + entry.title, () => this.enter(entry.id));
            button.className = "notes-folder-result";
            list.append(button);
        }
        return this.children.length > 0;
    }
    private offset = 0;
    private generation = 0;
    constructor(
        private api: NotesApi,
        private actions: Actions,
    ) {
        this.nav.className = "notes-discovery-nav";
        this.nav.setAttribute("aria-label", "Notes navigation");
        this.nav.append(this.view, this.entries);
        this.view.onchange = () => {
            this.offset = 0;
            void this.render();
        };
        this.scope.onchange = () => actions.refresh();
        const label = document.createElement("label");
        this.flat.type = "checkbox";
        this.flat.onchange = () => actions.refresh();
        label.append(this.flat, " Include subfolders");
        const filter = this.makeButton("Filters", () => picker.showPopover());
        const picker = document.createElement("form");
        picker.popover = "auto";
        picker.className = "notes-filter-picker";
        const operator = select("Filter", [
            "Tag has any of",
            "Exclude tags",
            "Modified from",
            "Modified through",
            "Minimum bytes",
            "Maximum bytes",
        ]);
        const value = document.createElement("input");
        value.required = true;
        value.setAttribute("aria-label", "Filter value");
        operator.onchange = () => {
            value.value = "";
            value.type = ["text", "text", "date", "date", "number", "number"][operator.selectedIndex]!;
            value.min = "0";
        };
        const add = document.createElement("button");
        add.textContent = "Add filter";
        picker.append(operator, value, add);
        picker.onsubmit = (e) => {
            e.preventDefault();
            try {
                const i = operator.selectedIndex;
                const filters = { ...this.filters };
                if (i < 2) {
                    const key = i === 0 ? "include" : "exclude";
                    const tags = value.value
                        .split(",")
                        .map((t) => t.trim().replace(/^#/, ""))
                        .filter(Boolean);
                    filters[key] = [...new Set([...(filters[key] ?? []), ...tags])];
                    if (filters[key].length > 32) throw Error("Choose up to 32 tags");
                } else if (i < 4) {
                    const day = new Date(value.value + "T00:00:00");
                    if (i === 3) day.setDate(day.getDate() + 1);
                    filters[i === 2 ? "modifiedFrom" : "modifiedBefore"] = day.getTime();
                } else filters[i === 4 ? "minBytes" : "maxBytes"] = value.valueAsNumber;
                if (
                    (filters.minBytes ?? 0) > (filters.maxBytes ?? Infinity) ||
                    (filters.modifiedFrom ?? 0) >= (filters.modifiedBefore ?? Infinity)
                )
                    throw Error("Check the filter range");
                this.filters = filters;
                value.value = "";
                picker.hidePopover();
                filter.focus();
                this.changed();
            } catch (error) {
                actions.error(error);
            }
        };
        this.bar.append(filter, picker);
        this.secondary.append(
            label,
            this.makeButton("Pin search", async () => {
                const saved = {
                    ...actions.capture(),
                    folder: this.folder,
                    local: this.scope.selectedIndex === 1,
                    flat: this.flat.checked,
                    filters: this.filters,
                };
                const title = await this.ask("Name this search", saved.query);
                if (title)
                    await api.library("pin", {
                        kind: "search",
                        id: crypto.randomUUID(),
                        title,
                        value: JSON.stringify(saved),
                    });
                await this.render();
            }),
        );
    }
    private makeButton(label: string, action: () => unknown) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.onclick = () => {
            void Promise.resolve()
                .then(action)
                .catch((e) => this.actions.error(e));
        };
        return b;
    }
    private ask(label: string, initial = ""): Promise<string | null> {
        const dialog = document.createElement("dialog"),
            form = document.createElement("form"),
            input = document.createElement("input");
        const name = document.createElement("label");
        name.textContent = label;
        name.append(input);
        input.required = true;
        input.value = initial;
        const save = document.createElement("button");
        save.textContent = "Save";
        dialog.className = "notes-name-dialog";
        dialog.setAttribute("aria-label", label);
        const buttons = document.createElement("footer");
        save.className = "notes-button notes-button-primary";
        const cancel = this.makeButton("Cancel", () => dialog.close());
        cancel.className = "notes-button";
        buttons.append(cancel, save);
        form.append(name, buttons);
        form.onsubmit = (e) => {
            e.preventDefault();
            dialog.close("save");
        };
        dialog.append(form);
        this.nav.closest("main")!.append(dialog);
        dialog.showModal();
        input.focus();
        input.select();
        return new Promise((resolve) => {
            dialog.onclose = () => {
                dialog.remove();
                resolve(dialog.returnValue === "save" ? input.value.trim() : null);
            };
        });
    }
    private changed() {
        this.chips.replaceChildren();
        const names = {
            include: "Has tag",
            exclude: "Exclude tag",
            modifiedFrom: "From",
            modifiedBefore: "Through",
            minBytes: "Minimum bytes",
            maxBytes: "Maximum bytes",
        };
        for (const key of Object.keys(this.filters) as (keyof Filters)[]) {
            const value = this.filters[key];
            for (const item of Array.isArray(value) ? value : [value]) {
                const date = key === "modifiedFrom" || key === "modifiedBefore";
                const text = date
                    ? new Date(Number(item) - (key === "modifiedBefore" ? 1 : 0)).toLocaleDateString()
                    : String(item);
                const chip = this.makeButton(names[key] + " " + text + " ×", () => {
                    if (key === "include" || key === "exclude") {
                        const left = this.filters[key]?.filter((v) => v !== item);
                        if (left?.length) this.filters[key] = left;
                        else delete this.filters[key];
                    } else delete this.filters[key];
                    this.changed();
                });
                chip.style.color =
                    key === "include"
                        ? "var(--vera-success)"
                        : key === "exclude"
                          ? "var(--vera-warning)"
                          : "var(--vera-link)";
                this.chips.append(chip);
            }
        }
        this.actions.refresh();
    }
    options(query: string) {
        const searching = Boolean(query.trim() || Object.keys(this.filters).length);
        const scoped = !searching || this.scope.selectedIndex === 1;
        return {
            ...this.filters,
            folder: scoped ? this.folder : undefined,
            descendants: searching || this.flat.checked,
        };
    }
    async render() {
        const generation = ++this.generation;
        try {
            const view = this.view.value;
            const rows = await this.api.library<Entry[]>(
                view === "Folders" ? "folders" : view === "Tags" ? "tags" : "pins",
                { folder: this.folder, offset: this.offset },
            );
            const folder = this.folder ? await this.api.library<Entry>("folder", { folder: this.folder }) : null;
            const [parent, siblings] = folder && view === "Folders" ? await Promise.all([
                folder.parent ? this.api.library<Entry>("folder", { folder: folder.parent }) : null,
                this.api.library<Entry[]>("folders", { folder: folder.parent ?? "", offset: 0 }),
            ]) : [null, []];
            if (generation !== this.generation) return;
            if (view === "Folders" && this.offset === 0) {
                const next = rows.slice(0, 50);
                const changed = next.length !== this.children.length || next.some((r, i) => r.id !== this.children[i]?.id || r.title !== this.children[i]?.title);
                this.children = next;
                if (changed) this.actions.refresh();
            }
            const frag = document.createDocumentFragment();
            if (view === "Folders") {
                if (folder) frag.append(this.makeButton("↑ Parent", () => this.enter(folder.parent ?? "")));
                if (folder) {
                    const parentName = parent?.title ?? "Notes";
                    frag.append(this.makeButton("▾ " + parentName, () => this.enter(folder.parent ?? "")));
                    const branch = document.createElement("div");
                    branch.className = "notes-tree-branch";
                    const visible = siblings.slice(0, 50);
                    if (!visible.some(item => item.id === folder.id)) visible.push(folder);
                    for (const item of visible) {
                        const current = item.id === folder.id;
                        const node = this.makeButton((current ? "▾ " : "▸ ") + item.title, () => this.enter(item.id));
                        branch.append(node);
                        if (current) {
                            node.setAttribute("aria-current", "location");
                            const children = document.createElement("div");
                            children.className = "notes-tree-branch";
                            for (const child of rows.slice(0, 50)) children.append(this.makeButton("▸ " + child.title, () => this.enter(child.id)));
                            branch.append(children);
                        }
                    }
                    frag.append(branch);
                }
                frag.append(
                    this.makeButton("New folder", async () => {
                        const title = await this.ask("Folder name");
                        if (title) {
                            const f = await this.api.library<Entry>("createFolder", {
                                folder: this.folder,
                                title,
                            });
                            await this.enter(f.id);
                        }
                    }),
                );
            }
            for (const row of rows.slice(0, 50)) {
                if (view === "Folders") {
                    if (!folder) frag.append(this.makeButton("▸ " + row.title, () => this.enter(row.id)));
                }
                else if (view === "Tags")
                    frag.append(
                        this.makeButton("#" + row.title + " (" + row.total + ")", () => {
                            this.filters.include = [...new Set([...(this.filters.include ?? []), row.title])];
                            this.changed();
                        }),
                    );
                else {
                    frag.append(
                        this.makeButton(row.title, async () => {
                            if (row.kind === "note") {
                                await this.actions.open(row.id);
                                return;
                            }
                            const saved = JSON.parse(row.value!) as SavedSearch;
                            if (saved.folder) await this.api.library("folder", { folder: saved.folder });
                            this.folder = saved.folder;
                            this.scope.selectedIndex = saved.local ? 1 : 0;
                            this.flat.checked = saved.flat;
                            this.filters = saved.filters;
                            this.actions.restore(saved);
                            this.changed();
                        }),
                        this.makeButton("Unpin " + row.title, async () => {
                            await this.api.library("unpin", { id: row.id });
                            await this.render();
                        }),
                    );
                }
            }
            if (this.offset)
                frag.append(
                    this.makeButton("Previous", () => {
                        this.offset -= 50;
                        return this.render();
                    }),
                );
            if (rows.length > 50)
                frag.append(
                    this.makeButton("Next", () => {
                        this.offset += 50;
                        return this.render();
                    }),
                );
            this.entries.replaceChildren(frag);
        } catch (e) {
            if (generation === this.generation) this.actions.error(e);
        }
    }
    private async enter(id: string) {
        const folder = id ? await this.api.library<Entry>("folder", { folder: id }) : null;
        const title = folder?.title ?? "Notes";
        const page = document.createElement("article");
        page.className = "notes-editor notes-folder-page";
        const name = document.createElement("h1");
        name.textContent = title;
        page.append(name);
        if (folder) {
            const intro = document.createElement("textarea");
            intro.value = folder.introduction ?? "";
            intro.setAttribute("aria-label", "Folder introduction");
            intro.onchange = () => void this.api.library("intro", { folder: id, value: intro.value }).catch(this.actions.error);
            const rename = async () => {
                const value = await this.ask("Folder name", title);
                if (!value) return;
                await this.api.library("renameFolder", { folder: id, title: value });
                await this.enter(id);
            };
            const button = this.makeButton(title, rename);
            button.setAttribute("aria-label", "Rename folder");
            name.replaceChildren(button);
            page.append(intro);
        }
        const contents = document.createElement("h2");
        contents.textContent = "Contents";
        page.append(contents);
        const [folders, notes] = await Promise.all([
            this.api.library<Entry[]>("folders", { folder: id, offset: 0 }),
            this.api.discover("", 0, { folder: id, descendants: false }),
        ]);
        for (const child of folders.slice(0, 50)) page.append(this.makeButton(child.title, () => this.enter(child.id)));
        for (const note of notes.notes) page.append(this.makeButton(note.title, () => this.actions.open(note.id)));
        if (!await this.actions.showFolder(page, title)) return;
        this.children = folders.slice(0, 50);
        this.folder = id;
        this.offset = 0;
        this.actions.restore({ query: "", field: "any", method: "keyword", sort: "" });
        this.changed();
        await this.render();
    }
    noteActions(id: string, title: string) {
        return [
            this.makeButton("Pin note", async () => {
                await this.api.library("pin", { id, title, kind: "note", value: id });
                await this.render();
            }),
            this.makeButton("Add tag", async () => {
                const tag = await this.ask("Tag name");
                if (tag) {
                    await this.api.library("tag", { id, tag: tag.replace(/^#/, "") });
                    await this.render();
                    this.actions.refresh();
                }
            }),
            this.makeButton("Move to " + (this.folder ? "selected folder" : "root"), async () => {
                await this.api.library("moveNote", { id, folder: this.folder });
                this.actions.refresh();
            }),
        ];
    }
}
