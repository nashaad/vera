import { afterEach, beforeEach, expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

interface FakeFolder { id: string; title: string; parent: string | null }
interface FakeNote { id: string; title: string; folder: string | null }
interface FakePin { id: string; title: string; kind: string; value: string }
interface Call { readonly name: string; readonly body: Record<string, unknown> }

let restore: () => void;
let originalFetch: typeof fetch;
let folders: FakeFolder[];
let notes: FakeNote[];
let pins: FakePin[];
let calls: Call[];
let root: HTMLElement;
let stop: (() => void) | undefined;

function json(value: unknown, status = 200): Response {
    return Response.json(value, { status });
}

function library(body: Record<string, unknown>): Response {
    const folder = (body.folder as string | undefined) || null;
    const children = (parent: string | null) => folders.filter(item => item.parent === parent);
    switch (body.action) {
        case "folders":
            return json(children(folder).map(item => ({ id: item.id, title: item.title, hasChildren: children(item.id).length > 0 })));
        case "entries":
            return json([
                ...children(folder).map(item => ({ id: item.id, title: item.title, kind: "folder", hasChildren: children(item.id).length > 0 })),
                ...notes.filter(note => note.folder === folder).map(note => ({ id: note.id, title: note.title, kind: "note" })),
            ]);
        case "path": {
            const steps: FakeFolder[] = [];
            for (let at = folders.find(item => item.id === folder); at; at = folders.find(item => item.id === at!.parent)) steps.unshift(at);
            return json(steps);
        }
        case "folder": {
            const record = folders.find(item => item.id === folder)!;
            return json({ ...record, introduction: "" });
        }
        case "pins": return json(pins);
        case "pin":
            pins.push({ id: body.id as string, title: body.title as string, kind: body.kind as string, value: body.value as string });
            return json({});
        case "unpin":
            pins = pins.filter(pin => pin.id !== body.id);
            return json({});
        case "renameFolder":
            folders.find(item => item.id === folder)!.title = body.title as string;
            return json({});
        case "moveNote": {
            const note = notes.find(item => item.id === body.id)!;
            if (body.from !== undefined && ((body.from as string) || null) !== note.folder) {
                return json({ error: "Note moved elsewhere. Reopen it to see its current location." }, 409);
            }
            note.folder = folder;
            return json({});
        }
        case "tags": return json([]);
        default: throw new Error(`Unexpected library action ${String(body.action)}`);
    }
}

function discover(body: Record<string, unknown>): Response {
    const words = String(body.query).toLowerCase();
    const scoped = body.folder === undefined ? notes : notes.filter(note => note.folder === ((body.folder as string) || null));
    const found = scoped.filter(note => !words || note.title.toLowerCase().includes(words));
    return json({
        notes: found.map((note, index) => ({ id: note.id, title: note.title, updatedAt: index, snippet: "", folder: note.folder, path: body.paths ? "Notes" : undefined })),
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
    calls = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
        calls.push({ name, body });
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
        if (name === "conflicts") return json({ conflicts: [], next_before: null });
        if (name === "editors") return json({ pages: [], nextOffset: null });
        if (name === "editor-default") return json({ editor: null });
        if (name === "backlinks") return json({ backlinks: [], next_cursor: null });
        if (name === "head") return json({ rev: 1, title: notes[0]!.title });
        throw new Error(`Unexpected route ${name}`);
    }) as typeof fetch;
    root = document.createElement("div");
    document.body.append(root);
    stop = mount(root, { api: "http://localhost/", desktop: new FakeDesktop() });
});

afterEach(async () => {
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
    expect(Array.from(menu.querySelectorAll("[role=menuitem]"), item => item.textContent)).toEqual(["Open in new tab", "PinP", "RenameR", "Move to…"]);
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
    await waitFor(() => root.querySelector<HTMLInputElement>(".notes-title")?.value === "Harbor log");
    key(openMenu(row("Harbor log")!), "R");
    const input = root.querySelector<HTMLInputElement>(".notes-list .notes-rename")!;
    input.value = "Harbor diary";
    key(input, "Enter");
    await waitFor(() => row("Harbor diary") !== undefined);
    expect(root.querySelector<HTMLInputElement>(".notes-title")!.value).toBe("Harbor diary");
    expect(row("Harbor diary")!.getAttribute("aria-current")).toBe("true");
});

test("Pin adds a note to the Pinned view and Unpin removes it", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    key(openMenu(row("Harbor log")!), "p");
    await waitFor(() => pins.length === 1);
    expect(pins[0]).toEqual({ id: "n1", title: "Harbor log", kind: "note", value: "n1" });
    const mode = root.querySelector<HTMLSelectElement>('select[aria-label="Navigation view"]')!;
    mode.value = "pins";
    mode.dispatchEvent(new window.Event("change"));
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
    await waitFor(() => root.querySelector(".notes-title") !== null);
    row("Projects")!.click();
    await waitFor(() => root.querySelector(".notes-folder-page h2")?.textContent === "Projects");
    expect(root.querySelector(".notes-title")).toBeNull();
    expect(root.querySelector(".notes-discovery h1")!.textContent).toBe("Projects");
    await waitFor(() => row("Drift log") !== undefined);
    const back = root.querySelector<HTMLButtonElement>('[aria-label="Back"]')!;
    expect(back.hidden).toBe(false);
    back.click();
    await waitFor(() => root.querySelector<HTMLInputElement>(".notes-title")?.value === "Harbor log");
    await waitFor(() => row("Harbor log") !== undefined);
    expect(root.querySelector(".notes-folder-page")).toBeNull();
});

test("the search palette sends the words, previews the selection and opens it with Enter", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    root.querySelector<HTMLButtonElement>('.discovery-heading [aria-label="Search notes"]')!.click();
    const palette = root.querySelector<HTMLDialogElement>(".notes-palette")!;
    expect(palette.open).toBe(true);
    const input = palette.querySelector<HTMLInputElement>(".notes-palette-input")!;
    await waitFor(() => palette.querySelectorAll(".notes-palette-row").length === 3);
    expect(calls.filter(call => call.name === "discover").at(-1)!.body).toMatchObject({ query: "", sort: "modifiedDesc", paths: true });
    input.value = "drift";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await waitFor(() => palette.querySelectorAll(".notes-palette-row").length === 1);
    const last = calls.filter(call => call.name === "discover").at(-1)!.body;
    expect(last).toMatchObject({ query: "drift", descendants: false, paths: true, method: "keyword", sort: "relevance" });
    expect("folder" in last).toBe(false);
    expect(palette.querySelector(".notes-palette-path")!.textContent).toBe("Notes");
    await waitFor(() => palette.querySelector(".notes-palette-preview h2")?.textContent === "Drift log");
    key(input, "Enter");
    await waitFor(() => root.querySelector<HTMLInputElement>(".notes-title")?.value === "Drift log");
    await waitFor(() => !palette.isConnected);
});

test("Title only sends the words as a title filter", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    root.querySelector<HTMLButtonElement>('.discovery-heading [aria-label="Search notes"]')!.click();
    const palette = root.querySelector<HTMLDialogElement>(".notes-palette")!;
    const input = palette.querySelector<HTMLInputElement>(".notes-palette-input")!;
    input.value = "harbor";
    byText("Aa Title only", palette)!.click();
    await waitFor(() => calls.some(call => call.name === "discover" && call.body.title === "harbor"));
    expect(calls.filter(call => call.name === "discover").at(-1)!.body).toMatchObject({ query: "", title: "harbor" });
    key(input, "Escape");
    expect(palette.isConnected).toBe(false);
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

function tabTitles(): string[] {
    return Array.from(root.querySelectorAll(".notes-tab"), tab => `${tab.getAttribute("aria-selected") === "true" ? "*" : ""}${tab.querySelector(".notes-tab-title")!.textContent}`);
}

function tab(title: string): HTMLElement {
    return Array.from(root.querySelectorAll<HTMLElement>(".notes-tab")).find(item => item.querySelector(".notes-tab-title")!.textContent === title)!;
}

function openTitle(): string | undefined {
    return root.querySelector<HTMLInputElement>(".notes-title")?.value;
}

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
    expect(root.querySelectorAll(".notes-title")).toHaveLength(1);
    tab("Harbor log").click();
    await waitFor(() => openTitle() === "Harbor log");
    expect(tabTitles()).toEqual(["Quay log", "*Harbor log"]);
    expect(root.querySelectorAll(".notes-title")).toHaveLength(1);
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
    expect(root.querySelector(".notes-empty")!.textContent).toBe("Select a note or create one.");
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

test("a palette click only previews; double-click or Open opens the note in a new tab", async () => {
    await waitFor(() => row("Harbor log") !== undefined);
    row("Harbor log")!.click();
    await waitFor(() => openTitle() === "Harbor log");
    root.querySelector<HTMLButtonElement>('.discovery-heading [aria-label="Search notes"]')!.click();
    const palette = root.querySelector<HTMLDialogElement>(".notes-palette")!;
    await waitFor(() => palette.querySelectorAll(".notes-palette-row").length === 3);
    const option = (title: string) => Array.from(palette.querySelectorAll<HTMLElement>(".notes-palette-row"))
        .find(item => item.querySelector(".notes-palette-title")!.textContent === title)!;
    option("Quay log").click();
    await waitFor(() => palette.querySelector(".notes-palette-preview h2")?.textContent === "Quay log");
    expect(palette.open).toBe(true);
    expect(openTitle()).toBe("Harbor log");
    palette.querySelector<HTMLButtonElement>(".notes-palette-open")!.click();
    await waitFor(() => openTitle() === "Quay log");
    expect(tabTitles()).toEqual(["Harbor log", "*Quay log"]);
    root.querySelector<HTMLButtonElement>('.discovery-heading [aria-label="Search notes"]')!.click();
    const again = root.querySelector<HTMLDialogElement>(".notes-palette")!;
    await waitFor(() => again.querySelectorAll(".notes-palette-row").length === 3);
    const drift = Array.from(again.querySelectorAll<HTMLElement>(".notes-palette-row"))
        .find(item => item.querySelector(".notes-palette-title")!.textContent === "Drift log")!;
    drift.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
    await waitFor(() => openTitle() === "Drift log");
    expect(tabTitles()).toEqual(["Harbor log", "Quay log", "*Drift log"]);
});
