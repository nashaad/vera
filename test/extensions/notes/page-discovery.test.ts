import { afterEach, beforeEach, expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { validNotesSession } from "../../../extensions/notes/desktop-placement.ts";
import { installDOM } from "../../dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

interface FakeFolder { id: string; title: string; parent: string | null }
interface FakeNote { id: string; title: string; folder: string | null }
interface FakePin { id: string; title: string; kind: string; value: string; snippet: string }
interface Call { readonly name: string; readonly body: Record<string, unknown>; readonly keepalive?: boolean }

let restore: () => void;
let innerWidthBefore: PropertyDescriptor | undefined;
let originalFetch: typeof fetch;
let folders: FakeFolder[];
let notes: FakeNote[];
let pins: FakePin[];
let failMove: boolean;
let desktop: FakeDesktop;
let calls: Call[];
let root: HTMLElement;
let stop: (() => void) | undefined;
let layoutStore: Record<string, unknown>;
let viewStore: string;
let holdLayoutRead: boolean;
let releaseLayoutRead: (() => void) | undefined;

function json(value: unknown, status = 200): Response {
    return Response.json(value, { status });
}

function library(body: Record<string, unknown>): Response {
    const folder = (body.folder as string | undefined) || null;
    const children = (parent: string | null) => folders.filter(item => item.parent === parent);
    const isPinned = (kind: string, id: string) => pins.some(pin => pin.kind === kind && pin.id === id);
    const maybePin = (row: Record<string, unknown>, kind: string) =>
        body.pinned === true ? { ...row, pinned: isPinned(kind, String(row.id)) } : row;
    switch (body.action) {
        case "folders":
            return json(children(folder).map(item => maybePin({ id: item.id, title: item.title, hasChildren: children(item.id).length > 0 }, "folder")));
        case "entries":
            return json([
                ...children(folder).map(item => maybePin({ id: item.id, title: item.title, kind: "folder", hasChildren: children(item.id).length > 0 }, "folder")),
                ...notes.filter(note => note.folder === folder).map(note => maybePin({ id: note.id, title: note.title, kind: "note" }, "note")),
            ]);
        case "path": {
            const steps: FakeFolder[] = [];
            for (let at = folders.find(item => item.id === folder); at; at = folders.find(item => item.id === at!.parent)) steps.unshift(at);
            return json(steps);
        }
        case "notePath": {
            const note = notes.find(item => item.id === body.id);
            const steps: FakeFolder[] = [];
            for (let at = folders.find(item => item.id === note?.folder); at; at = folders.find(item => item.id === at!.parent)) steps.unshift(at);
            return json(steps);
        }
        case "createFolder": {
            const id = `f${folders.length + 1}`;
            folders.push({ id, title: body.title as string, parent: folder });
            return json({ id });
        }
        case "folder": {
            const record = folders.find(item => item.id === folder)!;
            return json({ ...record, introduction: "" });
        }
        case "pins": return json(pins);
        case "pin":
            pins.push({ id: body.id as string, title: body.title as string, kind: body.kind as string, value: body.value as string, snippet: "" });
            return json({});
        case "unpin":
            pins = pins.filter(pin => pin.id !== body.id);
            return json({});
        case "renameFolder":
            folders.find(item => item.id === folder)!.title = body.title as string;
            return json({});
        case "moveNote": {
            if (failMove) return json({ error: "The note could not be moved." }, 500);
            const note = notes.find(item => item.id === body.id)!;
            if (body.from !== undefined && ((body.from as string) || null) !== note.folder) {
                return json({ error: "Note moved elsewhere. Reopen it to see its current location." }, 409);
            }
            note.folder = folder;
            return json({});
        }
        case "tags": return json([{ title: "harbor", total: 1 }]);
        default: throw new Error(`Unexpected library action ${String(body.action)}`);
    }
}

function discover(body: Record<string, unknown>): Response {
    const words = String(body.query).toLowerCase();
    const scoped = body.folder === undefined ? notes : notes.filter(note => note.folder === ((body.folder as string) || null));
    const found = scoped.filter(note => !words || note.title.toLowerCase().includes(words));
    const isPinned = (id: string) => pins.some(pin => pin.kind === "note" && pin.id === id);
    return json({
        notes: found.map((note, index) => ({
            id: note.id, title: note.title, updatedAt: index, snippet: "", folder: note.folder,
            path: body.paths ? "Notes" : undefined,
            ...(body.pinned === true ? { pinned: isPinned(note.id) } : {}),
        })),
        nextOffset: null,
        sort: "relevance",
    });
}

beforeEach(() => {
    restore = installDOM();
    window.HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
    window.HTMLDialogElement.prototype.close = function (this: HTMLDialogElement, value?: string) {
        if (value !== undefined) this.returnValue = value;
        this.open = false;
        this.dispatchEvent(new window.Event("close"));
    };
    window.HTMLElement.prototype.hidePopover = function () {};
    originalFetch = globalThis.fetch;
    folders = [{ id: "f1", title: "Projects", parent: null }, { id: "f2", title: "Vera", parent: "f1" }];
    notes = [{ id: "n1", title: "Harbor log", folder: null }, { id: "n2", title: "Drift log", folder: "f1" }, { id: "n3", title: "Quay log", folder: null }];
    pins = [];
    failMove = false;
    calls = [];
    innerWidthBefore = Object.getOwnPropertyDescriptor(window, "innerWidth");
    Object.defineProperty(window, "innerWidth", { value: 1200, configurable: true });
    layoutStore = { treeWidth: 264, splitWidth: 480, treeShare: 45, showTree: true, showList: true, arrange: "auto" };
    viewStore = "tree";
    holdLayoutRead = false;
    releaseLayoutRead = undefined;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
        calls.push({ name, body, keepalive: init?.keepalive === true });
        if (name === "library") return library(body);
        if (name === "discover") return discover(body);
        if (name === "rename") {
            notes.find(note => note.id === body.id)!.title = body.title as string;
            return json({});
        }
        if (name === "read") {
            const note = notes.find(item => item.id === body.id)!;
            return json({ rev: 1, title: note.title, text: "crow" });
        }
        if (name === "discovery-layout") {
            if (init?.method === "POST") layoutStore = body;
            else if (holdLayoutRead) {
                const snapshot = { ...layoutStore };
                await new Promise<void>(resolve => { releaseLayoutRead = resolve; });
                return json(snapshot);
            }
            return json(layoutStore);
        }
        if (name === "view-preference") {
            if (init?.method === "POST") viewStore = body.view as string;
            return json({ view: viewStore });
        }
        if (name === "conflicts") return json({ conflicts: [], next_before: null });
        if (name === "editors") return json({ pages: [], nextOffset: null });
        if (name === "editor-default") return json({ editor: null });
        if (name === "backlinks") return json({ backlinks: [], next_cursor: null });
        if (name === "head") return json({ rev: 1, title: notes.find(note => note.id === body.id)!.title });
        if (name === "create") {
            const note = { id: `n${notes.length + 1}`, title: body.title as string, folder: null };
            notes.push(note);
            return json({ id: note.id });
        }
        if (name === "trash") {
            const id = body.id as string;
            const gone = body.kind === "folder"
                ? notes.filter(note => !note.folder || note.folder === id).map(note => note.id)
                : [id];
            if (body.kind === "folder") folders = folders.filter(item => item.id !== id);
            else notes = notes.filter(note => note.id !== id);
            return json({ notes: gone });
        }
        throw new Error(`Unexpected route ${name}`);
    }) as typeof fetch;
    root = document.createElement("div");
    document.body.append(root);
    desktop = new FakeDesktop();
    stop = mount(root, { api: "http://localhost/", desktop });
});

afterEach(async () => {
    releaseLayoutRead?.();
    if (innerWidthBefore) Object.defineProperty(window, "innerWidth", innerWidthBefore);
    stop?.();
    await new Promise(resolve => setTimeout(resolve, 20));
    globalThis.fetch = originalFetch;
    restore();
});

async function waitFor(check: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 150; attempt++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for Notes");
}

function row(title: string): HTMLElement | undefined {
    return Array.from(root.querySelectorAll<HTMLElement>(".notes-list .notes-row"))
        .find(item => item.querySelector(".notes-row-title")!.textContent!.endsWith(title));
}

function byText(text: string, scope: ParentNode = root): HTMLButtonElement | undefined {
    return Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(item => item.textContent === text);
}

function key(target: EventTarget, name: string): void {
    target.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
}

function openMenu(target: HTMLElement): HTMLElement {
    target.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    return root.querySelector<HTMLElement>(".notes-context-menu")!;
}

test("the root lists its folders before its loose notes", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const titles = Array.from(root.querySelectorAll(".notes-list .notes-row-title"), item => item.textContent);
    expect(titles).toEqual(["▸  Projects", "Harbor log", "Quay log"]);
    expect(root.querySelector(".notes-discovery h1")!.textContent).toBe("Notes");
});

test("R renames only from the open row menu", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const target = row("Harbor log")!;
    target.focus();
    key(target, "r");
    expect(root.querySelector(".notes-rename")).toBeNull();
    const menu = openMenu(target);
    expect(Array.from(menu.querySelectorAll("[role=menuitem]"), item => item.textContent)).toEqual(["Open in new tab", "PinP", "RenameR", "Move to…", "Tags…", "Delete"]);
    key(menu, "r");
    const input = root.querySelector<HTMLInputElement>(".notes-rename")!;
    expect(input.value).toBe("Harbor log");
    input.value = "Harbor diary";
    key(input, "Enter");
    await waitFor(() => row("Harbor diary") !== undefined);
    expect(calls.filter(call => call.name === "rename").map(call => call.body)).toEqual([{ id: "n1", title: "Harbor diary" }]);
});

test("renaming the open note updates its title field", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    key(openMenu(row("Harbor log")!), "R");
    const input = root.querySelector<HTMLInputElement>(".notes-list .notes-rename")!;
    input.value = "Harbor diary";
    key(input, "Enter");
    await waitFor(() => row("Harbor diary") !== undefined);
    expect(openTitle()).toBe("Harbor diary");
    expect(row("Harbor diary")!.getAttribute("aria-current")).toBe("true");
});

test("Pin adds a note to the Pinned view and Unpin removes it", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    key(openMenu(row("Harbor log")!), "p");
    await waitFor(() => pins.length === 1);
    expect(pins[0]).toEqual({ id: "n1", title: "Harbor log", kind: "note", value: "n1", snippet: "" });
    root.querySelector<HTMLButtonElement>('[aria-label="Navigation view"] [data-value="pins"]')!.click();
    const items = root.querySelector(".notes-tree-items")!;
    await waitFor(() => items.querySelector(".notes-tree-item") === null && byText("Harbor log", items) !== undefined);
    byText("Unpin", openMenu(byText("Harbor log", items)!))!.click();
    await waitFor(() => items.textContent === "No pinned items");
});

test("Move to… moves a note into a folder and Undo move puts it back", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    byText("Move to…", openMenu(row("Harbor log")!))!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".notes-move-dialog")!;
    await waitFor(() => byText("Projects", dialog) !== undefined);
    byText("Projects", dialog)!.click();
    await waitFor(() => byText("Move to Projects", dialog) !== undefined);
    byText("Move to Projects", dialog)!.click();
    await waitFor(() => row("Harbor log") === undefined);
    expect(notes[0]!.folder).toBe("f1");
    const undo = byText("Undo move")!;
    expect(undo.hidden).toBe(false);
    undo.click();
    await waitFor(() => row("Harbor log") !== undefined);
    expect(notes[0]!.folder).toBeNull();
    expect(undo.hidden).toBe(true);
});

test("Undo move explains when the item moved again", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    byText("Move to…", openMenu(row("Harbor log")!))!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".notes-move-dialog")!;
    await waitFor(() => byText("Projects", dialog) !== undefined);
    byText("Projects", dialog)!.click();
    await waitFor(() => byText("Move to Projects", dialog) !== undefined);
    byText("Move to Projects", dialog)!.click();
    await waitFor(() => row("Harbor log") === undefined);
    notes[0]!.folder = "f2";
    byText("Undo move")!.click();
    await waitFor(() => root.querySelector(".notes-notice")!.textContent === "Item moved again. Reopen it to see its current location.");
});

test("opening a folder shows its page, and Back returns to the note that was open", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => root.querySelector(".notes-tab-editor") !== null);
    row("Projects")!.click();
    await waitFor(() => root.querySelector(".notes-folder-page h2")?.textContent === "Projects");
    expect(root.querySelector(".notes-tab-editor")).toBeNull();
    expect(root.querySelector(".notes-discovery h1")!.textContent).toBe("Projects");
    await waitFor(() => row("Drift log") !== undefined);
    const back = root.querySelector<HTMLButtonElement>('[aria-label="Back"]')!;
    expect(back.hidden).toBe(false);
    back.click();
    await waitFor(() => openTitle() === "Harbor log");
    await waitFor(() => row("Harbor log") !== undefined);
    expect(root.querySelector(".notes-folder-page")).toBeNull();
});

test("turning off every part in View hides Discovery, and the toggle brings it back", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const layout = root.querySelector<HTMLElement>(".notes-layout")!;
    const discovery = root.querySelector<HTMLElement>(".notes-discovery")!;
    const checks = Array.from(root.querySelectorAll<HTMLInputElement>(".discovery-parts input[data-part]"));
    expect(checks).toHaveLength(2);
    checks[0]!.checked = false;
    checks[0]!.dispatchEvent(new window.Event("change"));
    expect(discovery.classList.contains("hide-tree")).toBe(true);
    checks[1]!.checked = false;
    checks[1]!.dispatchEvent(new window.Event("change"));
    expect(layout.classList.contains("reading-only")).toBe(true);
    expect(checks[1]!.checked).toBe(true);
    const toggle = root.querySelector<HTMLButtonElement>(".reading-toggle")!;
    expect(toggle.textContent).toBe("Show Discovery");
    expect(document.activeElement).toBe(toggle);
    toggle.click();
    expect(layout.classList.contains("reading-only")).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
});

test("Layout in View pins Discovery beside or above the note, and Auto clears both", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const layout = root.querySelector<HTMLElement>(".notes-layout")!;
    const select = root.querySelector<HTMLSelectElement>('.discovery-parts select[aria-label="Layout"]')!;
    expect(Array.from(select.options, option => option.textContent)).toEqual(["Auto", "Side by side", "Stacked"]);
    for (const [value, side, stacked] of [["stacked", false, true], ["side", true, false], ["auto", false, false]] as const) {
        select.value = value;
        select.dispatchEvent(new window.Event("change"));
        expect(layout.classList.contains("layout-side")).toBe(side);
        expect(layout.classList.contains("layout-stacked")).toBe(stacked);
    }
});

test("the folder tree expands a folder with the arrow keys", async () => {
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f1"]') !== null);
    const projects = root.querySelector<HTMLElement>('.notes-tree-item[data-key="f1"]')!;
    projects.focus();
    key(projects, "ArrowRight");
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f2"]') !== null);
    expect(root.querySelector('.notes-tree-item[data-key="n2"]')).not.toBeNull();
    key(root.querySelector<HTMLElement>('.notes-tree-item[data-key="f1"]')!, "ArrowLeft");
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f2"]') === null);
});

test("a folder hidden before Tree with notes does not leave Discovery empty", async () => {
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f1"]') !== null);
    const discovery = root.querySelector<HTMLElement>(".notes-discovery")!;
    const check = root.querySelector<HTMLInputElement>(".discovery-parts input[data-part=tree]")!;
    check.checked = false;
    check.dispatchEvent(new window.Event("change"));
    expect(discovery.classList.contains("hide-tree")).toBe(true);
    const select = root.querySelector<HTMLSelectElement>('.discovery-parts select[aria-label="Notes view"]')!;
    select.value = "tree";
    select.dispatchEvent(new window.Event("change"));
    expect(discovery.classList.contains("hide-tree")).toBe(false);
});

test("Notes view in View swaps the tree and list for one tree with notes, and back", async () => {
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f1"]') !== null);
    const discovery = root.querySelector<HTMLElement>(".notes-discovery")!;
    const select = root.querySelector<HTMLSelectElement>('.discovery-parts select[aria-label="Notes view"]')!;
    expect(Array.from(select.options, option => option.textContent)).toEqual(["Tree with notes", "Tree and list"]);
    select.value = "tree";
    select.dispatchEvent(new window.Event("change"));
    expect(discovery.classList.contains("tree-only")).toBe(true);
    const panel = root.querySelector<HTMLElement>(".discovery-parts > div")!;
    const shown = () => Array.from(panel.children).filter(item => !(item as HTMLElement).hidden).length;
    expect(shown()).toBe(4);
    expect(panel.querySelector<HTMLElement>(".discovery-parts-sort")!.hidden).toBe(false);
    expect(panel.querySelector<HTMLElement>("select[aria-label=Layout]")!.closest("label")!.hidden).toBe(false);
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="n1"]') !== null);
    const projects = root.querySelector<HTMLElement>('.notes-tree-item[data-key="f1"]')!;
    projects.click();
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f2"]') !== null);
    expect(root.querySelector('.notes-tree-item[data-key="n2"]')).not.toBeNull();
    root.querySelector<HTMLElement>('.notes-tree-item[data-key="f2"]')!.click();
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f2"]')?.getAttribute("aria-current") === "true");
    await waitFor(() => root.querySelector(".discovery-heading h1")!.textContent !== "Projects");
    expect(root.querySelector(".notes-folder-page")).toBeNull();
    // Switching views away and back keeps the path to the current folder open.
    for (const value of ["split", "tree"]) {
        select.value = value;
        select.dispatchEvent(new window.Event("change"));
    }
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f2"]') !== null);
    const menu = openMenu(root.querySelector<HTMLElement>('.notes-tree-item[data-key="f1"]')!);
    byText("Open folder page", menu)!.click();
    await waitFor(() => root.querySelector(".notes-folder-page h2")?.textContent === "Projects");
    expect(root.querySelector('.notes-tree-item[data-key="n2"]')).not.toBeNull();
    select.value = "split";
    select.dispatchEvent(new window.Event("change"));
    expect(discovery.classList.contains("tree-only")).toBe(false);
    expect(shown()).toBe(7);
});

function tabTitles(): string[] {
    return Array.from(root.querySelectorAll(".notes-tab"), tab => `${tab.getAttribute("aria-selected") === "true" ? "*" : ""}${tab.querySelector(".notes-tab-title")!.textContent}`);
}

function tab(title: string): HTMLElement {
    return Array.from(root.querySelectorAll<HTMLElement>(".notes-tab")).find(item => item.querySelector(".notes-tab-title")!.textContent === title)!;
}

function openTitle(): string | undefined {
    if (!root.querySelector("iframe.notes-tab-editor")) return undefined;
    return root.querySelector('.notes-tab[aria-selected=true] .notes-tab-title')?.textContent ?? undefined;
}

test("the title above an open note renames it", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    const title = root.querySelector<HTMLInputElement>(".notes-title")!;
    expect(title.value).toBe("Harbor log");
    title.value = "  Harbor diary  ";
    title.dispatchEvent(new window.Event("change"));
    await waitFor(() => openTitle() === "Harbor diary");
    expect(calls.filter(call => call.name === "rename").map(call => call.body)).toEqual([{ id: "n1", title: "Harbor diary" }]);
});

test("@core reading tabs: a click replaces the tab, Cmd-click adds one, and an open note switches to its tab", async () => {
    await waitFor(() => row("Quay log") !== undefined);
    expect(tabTitles()).toEqual(["*New tab"]);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(tabTitles()).toEqual(["*Harbor log"]);
    row("Quay log")!.click();
    await waitFor(() => openTitle() === "Quay log");
    expect(tabTitles()).toEqual(["*Quay log"]);
    row("Harbor log")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, metaKey: true }));
    await waitFor(() => openTitle() === "Harbor log");
    expect(tabTitles()).toEqual(["Quay log", "*Harbor log"]);
    row("Quay log")!.click();
    await waitFor(() => openTitle() === "Quay log");
    expect(tabTitles()).toEqual(["*Quay log", "Harbor log"]);
    expect(root.querySelectorAll(".notes-tab-editor")).toHaveLength(1);
    tab("Harbor log").click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(tabTitles()).toEqual(["Quay log", "*Harbor log"]);
    expect(root.querySelectorAll(".notes-tab-editor")).toHaveLength(1);
});

test("closing the active tab opens its neighbour, and closing the last tab leaves an empty one", async () => {
    await waitFor(() => row("Quay log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    byText("Open in new tab", openMenu(row("Quay log")!))!.click();
    await waitFor(() => openTitle() === "Quay log");
    expect(tabTitles()).toEqual(["Harbor log", "*Quay log"]);
    tab("Quay log").querySelector<HTMLButtonElement>(".notes-tab-close")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(tabTitles()).toEqual(["*Harbor log"]);
    tab("Harbor log").querySelector<HTMLButtonElement>(".notes-tab-close")!.click();
    await waitFor(() => openTitle() === undefined);
    expect(tabTitles()).toEqual(["*New tab"]);
    await waitFor(() => root.querySelectorAll(".notes-home-row").length === 3);
    expect([...root.querySelectorAll(".notes-home-row .notes-home-title")].map(item => item.textContent)).toEqual(["Harbor log", "Drift log", "Quay log"]);
});

test("the Notes home shows pins as cards and recent notes, and each opens or unpins", async () => {
    await waitFor(() => root.querySelectorAll(".notes-home-row").length === 3);
    expect(root.querySelector(".notes-home-card")).toBeNull();
    pins.push({ id: "n2", title: "Drift log", kind: "note", value: "n2", snippet: "Logged   the\ndrift." });
    key(openMenu(row("Harbor log")!), "p");
    await waitFor(() => root.querySelectorAll(".notes-home-card").length === 2);
    const cards = () => [...root.querySelectorAll(".notes-home-card")].map(card => card.querySelector(".notes-home-open")!.textContent);
    expect(cards()).toEqual(["Drift logLogged the drift.", "Harbor log"]);
    expect(calls.find(call => call.name === "discover" && call.body.sort === "modifiedDesc")?.body).toMatchObject({ descendants: true, paths: true });
    expect(root.querySelector(".notes-home-unpin")!.getAttribute("aria-label")).toBe("Unpin Drift log");
    const unpin = root.querySelector<HTMLButtonElement>(".notes-home-unpin")!;
    unpin.focus();
    unpin.click();
    await waitFor(() => cards().length === 1);
    expect(document.activeElement).toBe(root.querySelector(".notes-home-open"));
    expect(pins.map(pin => pin.id)).toEqual(["n1"]);
    root.querySelector<HTMLButtonElement>(".notes-home-row")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(root.querySelector(".notes-home")).toBeNull();
});

test("Recent in the tree returns the current tab to the Notes home and stays marked while it shows", async () => {
    const recent = () => root.querySelector<HTMLButtonElement>(".notes-tree-home")!;
    await waitFor(() => row("Harbor log") !== undefined);
    expect(recent().getAttribute("aria-current")).toBe("page");
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(recent().hasAttribute("aria-current")).toBe(false);
    recent().click();
    await waitFor(() => root.querySelectorAll(".notes-home-row").length === 3);
    expect(openTitle()).toBeUndefined();
    expect(tabTitles()).toEqual(["*New tab"]);
    expect(recent().getAttribute("aria-current")).toBe("page");
});

test("the Navigation view segments switch with arrow keys and keep one tab stop", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const segments = [...root.querySelectorAll<HTMLButtonElement>('[aria-label="Navigation view"] [role="tab"]')];
    expect(segments.map(segment => [segment.textContent, segment.getAttribute("aria-selected"), segment.tabIndex])).toEqual([["Folders", "true", 0], ["Tags", "false", -1], ["Pinned", "false", -1]]);
    segments[0]!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(segments.map(segment => segment.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);
    expect(document.activeElement).toBe(segments[2]!);
    const items = root.querySelector(".notes-tree-items")!;
    await waitFor(() => items.textContent === "No pinned items");
    segments[2]!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(segments[0]!.tabIndex).toBe(0);
});

test("a background tab closes without loading, and + adds an empty tab", async () => {
    await waitFor(() => row("Quay log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    row("Quay log")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, ctrlKey: true }));
    await waitFor(() => openTitle() === "Quay log");
    const reads = calls.filter(call => call.name === "read").length;
    tab("Harbor log").querySelector<HTMLButtonElement>(".notes-tab-close")!.click();
    expect(tabTitles()).toEqual(["*Quay log"]);
    expect(calls.filter(call => call.name === "read")).toHaveLength(reads);
    root.querySelector<HTMLButtonElement>(".notes-tab-add")!.click();
    await waitFor(() => openTitle() === undefined);
    expect(tabTitles()).toEqual(["Quay log", "*New tab"]);
});

test("@core search, a tag and a saved search open the desktop search on the Notes tab", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    root.querySelector<HTMLButtonElement>('.discovery-heading [aria-label="Search notes"]')!.click();
    expect(desktop.searches).toEqual([{ tab: "notes", query: "", options: {} }]);
    const segment = (value: string) => root.querySelector<HTMLButtonElement>(`[aria-label="Navigation view"] [data-value="${value}"]`)!;
    segment("tags").click();
    const items = root.querySelector(".notes-tree-items")!;
    await waitFor(() => byText("#harbor (1)", items) !== undefined);
    byText("#harbor (1)", items)!.click();
    expect(desktop.searches.at(-1)).toEqual({ tab: "notes", query: "", options: { tag: "harbor" } });
    pins.push({ id: "s1", title: "Logs", kind: "search", value: JSON.stringify({ folder: "f1", query: "log", filters: { include: ["x"] }, method: "semantic", sort: "titleAsc" }), snippet: "" });
    segment("pins").click();
    await waitFor(() => byText("Logs", items) !== undefined);
    byText("Logs", items)!.click();
    await waitFor(() => desktop.searches.length === 3);
    expect(desktop.searches.at(-1)).toEqual({ tab: "notes", query: "log", options: { sort: "titleAsc" } });
    expect(root.querySelector(".notes-palette")).toBeNull();
});

test("@core the desktop opens a note by id in a new reading tab", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(await desktop.openHandler!({ note: "n3" }, { history: false })).toBe(true);
    expect(openTitle()).toBe("Quay log");
    expect(tabTitles()).toEqual(["Harbor log", "*Quay log"]);
    expect(await desktop.openHandler!({ page: "x" }, { history: false })).toBe(false);
    stop?.();
    stop = undefined;
    expect(desktop.openHandler).toBeUndefined();
});

test("@core the desktop's New note query starts a note through the home action", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    expect(await desktop.openHandler!({ new: "1" }, { history: true })).toBe(false);
    expect(await desktop.openHandler!({ new: "1" }, { history: false })).toBe(true);
    await waitFor(() => openTitle() === "Untitled note");
    expect(calls.some(call => call.name === "create")).toBe(false);
    const input = root.querySelector<HTMLInputElement>(".notes-title")!;
    input.value = "New map";
    input.dispatchEvent(new window.Event("change"));
    await waitFor(() => desktop.visits.at(-1)?.query.note === "n4");
    expect(calls.filter(call => call.name === "create").map(call => call.body)).toEqual([{ title: "New map", text: "" }]);
});

for (const route of ["close", "home", "another", "page", "quit"]) {
    test(`@core untouched new note leaves no stored note or Back visit on ${route}`, async () => {
        await waitFor(() => row("Harbor log") !== undefined);
        await desktop.openHandler!({ new: "1" }, { history: false });
        expect(openTitle()).toBe("Untitled note");
        if (route === "close") await desktop.closeTabHandler!();
        if (route === "home") root.querySelector<HTMLButtonElement>(".notes-tree-home")!.click();
        if (route === "another") row("Harbor log")!.click();
        if (route === "page") { stop!(); stop = undefined; }
        if (route === "quit") window.dispatchEvent(new window.Event("pagehide"));
        if (route === "another") await waitFor(() => openTitle() === "Harbor log");
        expect(notes).toHaveLength(3);
        if (route === "home" || route === "close") await waitFor(() => root.querySelectorAll(".notes-home-row").length === 3);
        expect(row("Untitled note")).toBeUndefined();
        expect((await discover({ query: "Untitled" }).json()).notes).toEqual([]);
        expect(desktop.visits.some(visit => visit.query.note === "n4")).toBe(false);
        expect(calls.some(call => call.name === "create" || call.name === "delete")).toBe(false);
    });
}

test("@core leaving an untouched draft removes its tab on another tab, +, and a new-tab open", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    root.querySelector<HTMLButtonElement>(".notes-tab-add")!.click();
    await waitFor(() => openTitle() === undefined);
    await desktop.openHandler!({ new: "1" }, { history: false });
    expect(tabTitles()).toEqual(["Harbor log", "*Untitled note"]);
    tab("Harbor log").click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(tabTitles()).toEqual(["*Harbor log"]);

    root.querySelector<HTMLButtonElement>(".notes-tab-add")!.click();
    await waitFor(() => openTitle() === undefined);
    await desktop.openHandler!({ new: "1" }, { history: false });
    expect(tabTitles()).toEqual(["Harbor log", "*Untitled note"]);
    root.querySelector<HTMLButtonElement>(".notes-tab-add")!.click();
    await waitFor(() => openTitle() === undefined);
    expect(tabTitles()).toEqual(["Harbor log", "*New tab"]);

    await desktop.openHandler!({ new: "1" }, { history: false });
    expect(tabTitles()).toEqual(["Harbor log", "*Untitled note"]);
    expect(await desktop.openHandler!({ note: "n3" }, { history: false })).toBe(true);
    await waitFor(() => openTitle() === "Quay log");
    expect(tabTitles()).toEqual(["Harbor log", "*Quay log"]);
    expect(notes).toHaveLength(3);
    expect(calls.some(call => call.name === "create" || call.name === "delete")).toBe(false);
});

test("@core a whitespace-only draft does not block navigation", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    let created = 4;
    async function blankDraft() {
        await desktop.openHandler!({ new: "1" }, { history: false });
        const frame = root.querySelector("iframe")!;
        frame.dispatchEvent(new window.CustomEvent("notes-edit", { detail: "\n" }));
        const id = `n${created++}`;
        await waitFor(() => desktop.visits.at(-1)?.query.note === id);
        return id;
    }
    await blankDraft();
    expect(await desktop.closeTabHandler!()).toBe(true);
    await blankDraft();
    root.querySelector<HTMLButtonElement>(".notes-tree-home")!.click();
    await waitFor(() => root.querySelectorAll(".notes-home-row").length === 5);
    await blankDraft();
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    root.querySelector<HTMLButtonElement>(".notes-tab-add")!.click();
    await waitFor(() => openTitle() === undefined);
    await blankDraft();
    tab("Harbor log").click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(tabTitles()).toEqual(["*Harbor log", "Untitled note"]);
    expect(calls.filter(call => call.name === "create" && call.body.text === "\n")).toHaveLength(4);
});

test("@core opening a note already in another tab removes an untouched draft tab", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    root.querySelector<HTMLButtonElement>(".notes-tab-add")!.click();
    await waitFor(() => openTitle() === undefined);
    await desktop.openHandler!({ new: "1" }, { history: false });
    expect(tabTitles()).toEqual(["Harbor log", "*Untitled note"]);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(tabTitles()).toEqual(["*Harbor log"]);
    expect(notes).toHaveLength(3);
    expect(calls.some(call => call.name === "create" || call.name === "delete")).toBe(false);
});

test("@core a title-first draft waits for the committed title", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    await desktop.openHandler!({ new: "1" }, { history: false });
    const input = root.querySelector<HTMLInputElement>(".notes-title")!;
    input.value = "H";
    input.dispatchEvent(new window.Event("input"));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(calls.some(call => call.name === "create")).toBe(false);
    input.value = "Hello";
    input.dispatchEvent(new window.Event("input"));
    input.dispatchEvent(new window.Event("change"));
    await waitFor(() => desktop.visits.at(-1)?.query.note === "n4");
    expect(calls.filter(call => call.name === "create").map(call => call.body)).toEqual([{ title: "Hello", text: "" }]);
    expect(input.value).toBe("Hello");
    expect(tabTitles()).toEqual(["*Hello"]);
});

test("@core a pending title-first create keeps newer title typing and renames", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const baseFetch = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
        if (name !== "create") return baseFetch(input, init);
        calls.push({ name, body, keepalive: init?.keepalive === true });
        await gate;
        const note = { id: `n${notes.length + 1}`, title: body.title as string, folder: null };
        notes.push(note);
        return json({ id: note.id });
    }) as typeof fetch;
    await desktop.openHandler!({ new: "1" }, { history: false });
    const input = root.querySelector<HTMLInputElement>(".notes-title")!;
    input.value = "H";
    input.dispatchEvent(new window.Event("change"));
    await waitFor(() => calls.some(call => call.name === "create"));
    input.value = "Hello";
    input.dispatchEvent(new window.Event("input"));
    release();
    await waitFor(() => calls.some(call => call.name === "rename" && call.body.title === "Hello"));
    expect(input.value).toBe("Hello");
    expect(tabTitles()).toEqual(["*Hello"]);
    expect(notes.find(note => note.id === "n4")?.title).toBe("Hello");
});

test("@core pagehide with a pending folder draft create starts saving and keeps the rename and move", async () => {
    await waitFor(() => row("Projects") !== undefined);
    row("Projects")!.click();
    await waitFor(() => root.querySelector(".notes-folder-page h2")?.textContent === "Projects");
    byText("New note", openMenu(root.querySelector<HTMLElement>('.notes-tree-item[data-key="f1"]')!))!.click();
    await waitFor(() => openTitle() === "Untitled note");
    const frame = root.querySelector("iframe")!;
    let flushed = false;
    Object.defineProperty(frame, "contentWindow", {
        value: { noteTab: { dispose() {}, flush() { flushed = true; return Promise.resolve(true); }, context() { return ""; } } },
    });
    const baseFetch = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
        if (name !== "create") return baseFetch(input, init);
        calls.push({ name, body, keepalive: init?.keepalive === true });
        await gate;
        const note = { id: `n${notes.length + 1}`, title: body.title as string, folder: null };
        notes.push(note);
        return json({ id: note.id });
    }) as typeof fetch;
    const input = root.querySelector<HTMLInputElement>(".notes-title")!;
    input.value = "H";
    input.dispatchEvent(new window.Event("change"));
    await waitFor(() => calls.some(call => call.name === "create"));
    input.value = "Hello";
    input.dispatchEvent(new window.Event("input"));
    window.dispatchEvent(new window.Event("pagehide"));
    expect(flushed).toBe(true);
    release();
    await waitFor(() => calls.some(call => call.name === "rename" && call.body.title === "Hello"));
    await waitFor(() => calls.some(call => call.name === "library" && call.body.action === "moveNote"));
    expect(calls.find(call => call.name === "library" && call.body.action === "moveNote")).toMatchObject({
        body: { action: "moveNote", id: "n4", folder: "f1" }, keepalive: true,
    });
    expect(calls.find(call => call.name === "rename" && call.body.title === "Hello")).toMatchObject({
        body: { id: "n4", title: "Hello" }, keepalive: true,
    });
    expect(input.value).toBe("Hello");
    expect(notes.find(note => note.id === "n4")?.folder).toBe("f1");
});

test("@core a body edit creates one note without replacing the editor", async () => {
    await desktop.openHandler!({ new: "1" }, { history: false });
    const frame = root.querySelector("iframe")!;
    frame.dispatchEvent(new window.CustomEvent("notes-edit", { detail: "Body" }));
    await waitFor(() => desktop.visits.at(-1)?.query.note === "n4");
    expect(root.querySelector("iframe")).toBe(frame);
    expect(calls.filter(call => call.name === "create").map(call => call.body)).toEqual([{ title: "Untitled note", text: "Body" }]);
    expect(desktop.visits.at(-1)?.query).toEqual({ note: "n4" });
});

test("@core a new note tells the desktop where it is until its first save names it", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    await desktop.openHandler!({ new: "1" }, { history: false });
    expect(desktop.visits.at(-1)?.query).toEqual({ new: "1" });
    root.querySelector("iframe")!.dispatchEvent(new window.CustomEvent("notes-edit", { detail: "Body" }));
    await waitFor(() => desktop.visits.at(-1)?.query.note === "n4");
});

test("@core Close Tab from the desktop closes the active note tab and passes on a lone empty tab", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const closeHidden = () => [...document.querySelectorAll<HTMLButtonElement>(".notes-tab-close")].map(button => button.hidden);
    expect(closeHidden()).toEqual([true]);
    expect(await desktop.closeTabHandler!()).toBe(false);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(await desktop.openHandler!({ note: "n3" }, { history: false })).toBe(true);
    expect(tabTitles()).toEqual(["Harbor log", "*Quay log"]);
    expect(closeHidden()).toEqual([false, false]);
    expect(await desktop.closeTabHandler!()).toBe(true);
    await waitFor(() => openTitle() === "Harbor log");
    expect(tabTitles()).toEqual(["*Harbor log"]);
    expect(await desktop.closeTabHandler!()).toBe(true);
    await waitFor(() => openTitle() === undefined);
    expect(await desktop.closeTabHandler!()).toBe(false);
    stop?.();
    stop = undefined;
    expect(desktop.closeTabHandler).toBeUndefined();
});

test("@core Notes records each note, folder and home it shows, and Back or Forward shows them in the current tab", async () => {
    const places = () => desktop.visits.map(visit => [visit.query, visit.replace]);
    await waitFor(() => row("Harbor log") !== undefined);
    expect(places()).toEqual([[{}, true]]);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    row("Projects")!.click();
    await waitFor(() => root.querySelector(".notes-folder-page h2")?.textContent === "Projects");
    root.querySelector<HTMLButtonElement>(".notes-tree-home")!.click();
    await waitFor(() => root.querySelector(".notes-home") !== null);
    expect(places()).toEqual([[{}, true], [{ note: "n1" }, false], [{ folder: "f1" }, false], [{}, false]]);

    const before = desktop.visits.length;
    expect(await desktop.openHandler!({ folder: "f1" }, { history: true })).toBe(true);
    await waitFor(() => root.querySelector(".notes-folder-page h2")?.textContent === "Projects");
    expect(await desktop.openHandler!({ note: "n3" }, { history: true })).toBe(true);
    await waitFor(() => openTitle() === "Quay log");
    expect(tabTitles()).toEqual(["*Quay log"]);
    expect(await desktop.openHandler!({}, { history: true })).toBe(true);
    await waitFor(() => root.querySelector(".notes-home") !== null);
    expect(tabTitles()).toEqual(["*New tab"]);
    expect(desktop.visits.slice(before).every(visit => !visit.replace)).toBe(true);
    expect(await desktop.openHandler!({}, { history: false })).toBe(false);
    expect(await desktop.openHandler!({ folder: "f1" }, { history: false })).toBe(false);
});

test("a folder row menu creates a folder inside that folder", async () => {
    await waitFor(() => row("Projects") !== undefined);
    const menu = openMenu(row("Projects")!);
    const labels = Array.from(menu.querySelectorAll("[role=menuitem]"), item => item.textContent);
    expect(labels).toContain("New note");
    expect(labels).toContain("New folder");
    byText("New folder", menu)!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".notes-name-dialog")!;
    const input = dialog.querySelector<HTMLInputElement>("input")!;
    input.value = "Logs";
    dialog.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => calls.some(call => call.name === "library" && call.body.action === "createFolder"
        && call.body.folder === "f1" && call.body.title === "Logs"));
});

test("a folder row menu creates a note inside that folder", async () => {
    await waitFor(() => row("Projects") !== undefined);
    byText("New note", openMenu(row("Projects")!))!.click();
    await waitFor(() => openTitle() === "Untitled note");
    const frame = root.querySelector("iframe")!;
    frame.dispatchEvent(new window.CustomEvent("notes-edit", { detail: "Log body" }));
    await waitFor(() => calls.some(call => call.name === "library" && call.body.action === "moveNote" && call.body.folder === "f1"));
});

test("opening a note from the desktop reveals it in the tree", async () => {
    await waitFor(() => row("Projects") !== undefined);
    expect(root.querySelector('.notes-tree-item[data-key="n2"]')).toBeNull();
    expect(await desktop.openHandler!({ note: "n2" }, { history: false })).toBe(true);
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="n2"]') !== null);
    expect(root.querySelector('.notes-tree-item[data-key="n2"]')!.getAttribute("aria-current")).toBe("true");
});

test("switching to a note tab reveals it in the tree", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(await desktop.openHandler!({ note: "n2" }, { history: false })).toBe(true);
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="n2"]') !== null);
    tab("Harbor log").click();
    await waitFor(() => openTitle() === "Harbor log");
    tab("Drift log").click();
    await waitFor(() => openTitle() === "Drift log");
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="n2"]')?.getAttribute("aria-current") === "true");
});

test("renaming a note in the tree updates the Notes home list", async () => {
    await waitFor(() => root.querySelectorAll(".notes-home-row").length === 3);
    key(openMenu(row("Harbor log")!), "r");
    const input = root.querySelector<HTMLInputElement>(".notes-rename")!;
    input.value = "Harbor diary";
    key(input, "Enter");
    await waitFor(() => Array.from(root.querySelectorAll(".notes-home-title")).some(item => item.textContent === "Harbor diary"));
});

test("deleting a note in the tree updates the Notes home list", async () => {
    await waitFor(() => root.querySelectorAll(".notes-home-row").length === 3);
    byText("Delete", openMenu(row("Quay log")!))!.click();
    root.querySelector<HTMLButtonElement>(".notes-name-dialog .notes-button-primary")!.click();
    await waitFor(() => row("Quay log") === undefined);
    await waitFor(() => root.querySelectorAll(".notes-home-row").length === 2);
});

test("a failed drag leaves its error visible", async () => {
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f1"]') !== null);
    failMove = true;
    const line = root.querySelector<HTMLElement>('.notes-tree-item[data-key="f1"]')!;
    const drop = new window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: {
        types: ["application/x-vera-item"],
        getData: (type: string) => type === "application/x-vera-item" ? JSON.stringify({ type: "notes.note", id: "n1" }) : "",
    } });
    line.dispatchEvent(drop);
    await waitFor(() => calls.some(call => call.name === "library" && call.body.action === "moveNote"));
    await new Promise(resolve => setTimeout(resolve, 30));
    const error = root.querySelector<HTMLElement>(".notes-error")!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain("The note could not be moved.");
});

test("a drag after a failed one clears the earlier error", async () => {
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f1"]') !== null);
    failMove = true;
    const drop = () => {
        // The tree redraws after a move, so each drop needs the row as it is now.
        const line = root.querySelector<HTMLElement>('.notes-tree-item[data-key="f1"]')!;
        const event = new window.Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: {
            types: ["application/x-vera-item"],
            getData: (type: string) => type === "application/x-vera-item" ? JSON.stringify({ type: "notes.note", id: "n1" }) : "",
        } });
        line.dispatchEvent(event);
    };
    drop();
    await waitFor(() => calls.some(call => call.name === "library" && call.body.action === "moveNote"));
    await waitFor(() => root.querySelector<HTMLElement>(".notes-error")?.hidden === false);
    failMove = false;
    drop();
    await waitFor(() => calls.filter(call => call.name === "library" && call.body.action === "moveNote").length === 2);
    await waitFor(() => root.querySelector<HTMLElement>(".notes-error")?.hidden === true);
});

test("dropping a note on the root keeps the session restorable", async () => {
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="f1"]') !== null);
    const dropOn = (key: string): void => {
        // The tree redraws after a move, so each drop needs the row as it is now.
        const target = root.querySelector<HTMLElement>(`.notes-tree-item[data-key="${key}"]`)!;
        const event = new window.Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: {
            types: ["application/x-vera-item"],
            getData: (type: string) => type === "application/x-vera-item" ? JSON.stringify({ type: "notes.note", id: "n1" }) : "",
        } });
        target.dispatchEvent(event);
    };
    dropOn("f1");
    await waitFor(() => calls.filter(call => call.name === "library" && call.body.action === "moveNote").length === 1);
    await waitFor(() => root.querySelector<HTMLElement>('.notes-tree-item[data-key="n1"]')?.dataset.parent === "f1");
    dropOn("");
    await waitFor(() => calls.filter(call => call.name === "library" && call.body.action === "moveNote").length === 2);
    const stored = window.sessionStorage.getItem(`vera.notes.session:${window.name}`);
    expect(stored).not.toBeNull();
    const state = (JSON.parse(stored!) as { state: unknown }).state;
    expect((state as { expanded: readonly string[] }).expanded).not.toContain("");
    expect(validNotesSession(state)).toBeDefined();
});

test("a pinned row offers Unpin in its row menu", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const before = calls.filter(call => call.name === "discover").length;
    key(openMenu(row("Harbor log")!), "p");
    await waitFor(() => pins.length === 1 && calls.filter(call => call.name === "discover").length > before);
    const labels = Array.from(openMenu(row("Harbor log")!).querySelectorAll("[role=menuitem]"), item => item.textContent);
    expect(labels.some(label => label?.startsWith("Unpin") === true)).toBe(true);
    expect(labels.some(label => label?.startsWith("Pin") === true)).toBe(false);
});

test("F2 renames the focused list and tree rows", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const item = row("Harbor log")!;
    item.focus();
    key(item, "F2");
    expect(root.querySelector<HTMLInputElement>(".notes-list .notes-rename")!.value).toBe("Harbor log");
    key(root.querySelector<HTMLInputElement>(".notes-list .notes-rename")!, "Escape");
    const folder = root.querySelector<HTMLElement>('.notes-tree-item[data-key="f1"]')!;
    folder.focus();
    key(folder, "F2");
    expect(root.querySelector<HTMLInputElement>(".notes-tree .notes-rename")!.value).toBe("Projects");
});

test("CmdOrCtrl+Shift+N starts a new note in the folder of the active note", async () => {
    await waitFor(() => row("Projects") !== undefined);
    row("Projects")!.click();
    await waitFor(() => root.querySelector(".notes-folder-page h2")?.textContent === "Projects");
    row("Drift log")!.click();
    await waitFor(() => openTitle() === "Drift log");
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "N", code: "KeyN", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    await waitFor(() => openTitle() === "Untitled note");
    const frame = root.querySelector("iframe")!;
    frame.dispatchEvent(new window.CustomEvent("notes-edit", { detail: "Log body" }));
    await waitFor(() => calls.some(call => call.name === "library" && call.body.action === "moveNote" && call.body.folder === "f1"));
});

test("CmdOrCtrl+Shift+N from a folder page with no active note starts at the root", async () => {
    await waitFor(() => row("Projects") !== undefined);
    row("Projects")!.click();
    await waitFor(() => root.querySelector(".notes-folder-page h2")?.textContent === "Projects");
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "N", code: "KeyN", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    await waitFor(() => openTitle() === "Untitled note");
    root.querySelector("iframe")!.dispatchEvent(new window.CustomEvent("notes-edit", { detail: "Root body" }));
    await waitFor(() => calls.some(call => call.name === "create"));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(calls.some(call => call.name === "library" && call.body.action === "moveNote")).toBe(false);
});

test("tabs and open folders survive a reload", async () => {
    stop?.();
    stop = undefined;
    root.remove();
    root = document.createElement("div");
    document.body.append(root);
    window.name = "pane-context-test-notes-center";
    desktop = new FakeDesktop();
    stop = mount(root, { api: "http://localhost/", desktop });
    await waitFor(() => row("Harbor log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    root.querySelector<HTMLButtonElement>('[aria-label="Toggle Projects"]')!.click();
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="n2"]') !== null);
    expect(await desktop.openHandler!({ note: "n2" }, { history: false })).toBe(true);
    await waitFor(() => openTitle() === "Drift log");
    expect(tabTitles()).toEqual(["Harbor log", "*Drift log"]);
    const previous = root;
    stop?.();
    stop = undefined;
    previous.remove();
    root = document.createElement("div");
    document.body.append(root);
    desktop = new FakeDesktop();
    stop = mount(root, { api: "http://localhost/", desktop });
    await waitFor(() => openTitle() === "Drift log");
    expect(tabTitles()).toEqual(["Harbor log", "*Drift log"]);
    await waitFor(() => root.querySelector('.notes-tree-item[data-key="n2"]') !== null);
    expect(root.querySelector('.notes-tree-item[data-key="n2"]')!.getAttribute("aria-current")).toBe("true");
    expect(root.querySelector<HTMLElement>('[aria-label="Toggle Projects"]')!.getAttribute("aria-expanded")).toBe("true");
});

function layoutSaves(): Record<string, unknown>[] {
    return calls.filter(call => call.name === "discovery-layout" && "treeWidth" in call.body).map(call => call.body);
}

function pointer(type: string, clientX: number): Event {
    return Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), { button: 0, pointerId: 1, clientX });
}

function grip(label: string): HTMLElement {
    return root.querySelector<HTMLElement>(`.notes-divider[aria-label="${label}"]`)!;
}

// jsdom has no pointer capture or layout, so the grip is given the geometry a drag needs.
function prepareDrag(): HTMLElement {
    const layout = root.querySelector<HTMLElement>(".notes-layout")!;
    layout.getBoundingClientRect = () => new window.DOMRect(0, 0, 1000, 800);
    for (const element of root.querySelectorAll<HTMLElement>(".notes-divider")) {
        element.setPointerCapture = () => {};
        element.releasePointerCapture = () => {};
        element.hasPointerCapture = () => true;
    }
    return layout;
}

function chooseView(view: "tree" | "split"): void {
    const select = root.querySelector<HTMLSelectElement>('.discovery-parts select[aria-label="Notes view"]')!;
    select.value = view;
    select.dispatchEvent(new window.Event("change"));
}

function sortRow(): HTMLElement {
    return Array.from(root.querySelectorAll<HTMLElement>(".discovery-parts-sort")).find(item => item.textContent!.startsWith("Sort"))!;
}

function openParts(): void {
    root.querySelector<HTMLDetailsElement>(".discovery-parts")!.open = true;
}

test("@core Sort is in every view and segment, and no settings dialog remains", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    expect(root.querySelector(".notes-settings")).toBeNull();
    expect(byText("Notes settings…")).toBeUndefined();
    expect(root.textContent).not.toContain("Notes settings");
    openParts();
    for (const view of ["split", "tree"] as const) {
        chooseView(view);
        for (const segment of ["Folders", "Tags", "Pinned"]) {
            byText(segment)!.click();
            expect(sortRow().hidden).toBe(false);
        }
    }
    chooseView("split");
    expect(sortRow().hidden).toBe(false);
});

test("View in the ⋯ menu is the first row and saves the choice at once", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    openParts();
    const first = root.querySelector<HTMLElement>(".discovery-parts > div")!.firstElementChild as HTMLElement;
    expect(first.textContent).toContain("View");
    expect(first.querySelector('select[aria-label="Notes view"]')).not.toBeNull();
    chooseView("split");
    await waitFor(() => calls.some(call => call.name === "view-preference" && call.body.view === "split"));
    expect(root.querySelector<HTMLDetailsElement>(".discovery-parts")!.open).toBe(true);
});

test("a view and width saved elsewhere appear when the app shows Notes again", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const discovery = root.querySelector<HTMLElement>(".notes-discovery")!;
    const view = root.querySelector<HTMLSelectElement>('select[aria-label="Notes view"]')!;
    const shownAgain = (frame: string): void => {
        window.dispatchEvent(new window.MessageEvent("message", {
            data: { channel: "vera-notes-shown-v1", frame }, source: window.parent,
        }));
    };
    expect(view.value).toBe("tree");
    viewStore = "split";
    layoutStore = { ...layoutStore, splitWidth: 520 };
    calls = [];
    shownAgain("another frame");
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(calls.filter(call => call.name === "view-preference")).toEqual([]);
    shownAgain(window.name);
    await waitFor(() => view.value === "split");
    expect(discovery.classList.contains("tree-only")).toBe(false);
    expect(root.querySelector('[aria-label="Resize Discovery"]')!.getAttribute("aria-valuenow")).toBe("520");
});

test("the ⋯ menu follows its button when a new view moves it", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const discovery = root.querySelector<HTMLElement>(".notes-discovery")!;
    const summary = root.querySelector<HTMLElement>(".discovery-parts summary")!;
    const panel = root.querySelector<HTMLElement>(".discovery-parts > div")!;
    summary.getBoundingClientRect = () => new window.DOMRect(discovery.classList.contains("tree-only") ? 200 : 400, 20, 28, 28);
    chooseView("tree");
    openParts();
    await waitFor(() => panel.style.left === "228px");
    chooseView("split");
    expect(panel.style.left).toBe("428px");
    chooseView("tree");
    expect(panel.style.left).toBe("228px");
});

test("@core a drag of the Discovery edge saves once, when the drag ends", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const layout = prepareDrag();
    const edge = grip("Resize Discovery");
    edge.dispatchEvent(pointer("pointerdown", 300));
    edge.dispatchEvent(pointer("pointermove", 320));
    edge.dispatchEvent(pointer("pointermove", 340));
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(layoutSaves()).toHaveLength(0);
    expect(layout.style.getPropertyValue("--notes-browse-width")).toBe("340px");
    edge.dispatchEvent(pointer("pointerup", 340));
    await waitFor(() => layoutSaves().length === 1);
    expect(layoutSaves()[0]!.treeWidth).toBe(340);
});

test("@core arrow keys on the Discovery edge and the tree edge save their steps", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    prepareDrag();
    key(grip("Resize Discovery"), "ArrowRight");
    await waitFor(() => layoutSaves().length === 1);
    expect(layoutSaves()[0]!.treeWidth).toBe(280);
    key(grip("Resize collection tree"), "ArrowRight");
    await waitFor(() => layoutSaves().length === 2);
    expect(layoutSaves()[1]!.treeShare).toBe(47);
});

test("each view keeps its own Discovery width", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    const layout = prepareDrag();
    key(grip("Resize Discovery"), "ArrowRight");
    expect(layout.style.getPropertyValue("--notes-browse-width")).toBe("280px");
    chooseView("split");
    expect(layout.style.getPropertyValue("--notes-browse-width")).toBe("480px");
    key(grip("Resize Discovery"), "ArrowLeft");
    chooseView("tree");
    expect(layout.style.getPropertyValue("--notes-browse-width")).toBe("280px");
    await waitFor(() => layoutSaves().some(saved => saved.treeWidth === 280 && saved.splitWidth === 464));
});

test("parts and Layout come back on a new page", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    openParts();
    chooseView("split");
    const list = root.querySelector<HTMLInputElement>('.discovery-parts input[data-part="results"]')!;
    list.checked = false;
    list.dispatchEvent(new window.Event("change"));
    const arrange = root.querySelector<HTMLSelectElement>('.discovery-parts select[aria-label="Layout"]')!;
    arrange.value = "stacked";
    arrange.dispatchEvent(new window.Event("change"));
    await waitFor(() => layoutSaves().some(saved => saved.showList === false && saved.arrange === "stacked"));

    const previous = root;
    stop?.();
    stop = undefined;
    previous.remove();
    root = document.createElement("div");
    document.body.append(root);
    desktop = new FakeDesktop();
    stop = mount(root, { api: "http://localhost/", desktop });
    await waitFor(() => root.querySelector<HTMLElement>(".notes-discovery")!.classList.contains("hide-results"));
    expect(root.querySelector<HTMLSelectElement>('.discovery-parts select[aria-label="Layout"]')!.value).toBe("stacked");
    expect(root.querySelector<HTMLElement>(".notes-layout")!.classList.contains("layout-stacked")).toBe(true);
});

test("a slow read of the layout does not undo a change made while it was pending", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    stop?.();
    stop = undefined;
    root.remove();
    root = document.createElement("div");
    document.body.append(root);
    holdLayoutRead = true;
    desktop = new FakeDesktop();
    stop = mount(root, { api: "http://localhost/", desktop });
    await waitFor(() => row("Harbor log") !== undefined);
    const layout = prepareDrag();
    key(grip("Resize Discovery"), "ArrowRight");
    expect(layout.style.getPropertyValue("--notes-browse-width")).toBe("280px");
    layoutStore = { ...layoutStore, treeWidth: 400 };
    releaseLayoutRead!();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(layout.style.getPropertyValue("--notes-browse-width")).toBe("280px");
    holdLayoutRead = false;
});
