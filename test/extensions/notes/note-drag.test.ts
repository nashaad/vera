import { afterEach, beforeEach, expect, test } from "bun:test";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { FolderPage } from "../../../extensions/notes/browser/discovery-folder-page.ts";
import { ResultList } from "../../../extensions/notes/browser/discovery-list.ts";
import { Tree } from "../../../extensions/notes/browser/discovery-tree.ts";
import type { Row } from "../../../extensions/notes/browser/discovery-types.ts";
import { installDOM } from "../../dom.ts";
import type { VeraAnnexDraggedItem } from "../../../src/sdk/annex-page-context.ts";

interface StartedDrag {
    readonly event: DragEvent;
    readonly item: VeraAnnexDraggedItem;
}

let restore: () => void;
let starts: StartedDrag[];
let ends: DragEvent[];
let accepts: boolean;
const desktop = {
    startItemDrag(event: DragEvent, item: VeraAnnexDraggedItem): boolean {
        starts.push({ event, item });
        return accepts;
    },
    endItemDrag(event: DragEvent): void { ends.push(event); },
};
const note: Row = { id: "note / 1", title: "Crow log", kind: "note", parent: "" };
const folder: Row = { id: "folder", title: "Harbor", kind: "folder", parent: "" };

beforeEach(() => {
    restore = installDOM();
    starts = [];
    ends = [];
    accepts = true;
});
afterEach(() => restore());

function drag(node: HTMLElement, target: HTMLElement = node): DragEvent {
    const event = new window.Event("dragstart", { bubbles: true, cancelable: true }) as DragEvent;
    target.dispatchEvent(event);
    return event;
}

function assertDrag(node: HTMLElement): void {
    expect(node.draggable).toBe(true);
    const event = drag(node);
    expect(event.defaultPrevented).toBe(false);
    expect(starts.at(-1)).toEqual({ event, item: { type: "notes.note", id: note.id } });
    node.dispatchEvent(new window.Event("dragend", { bubbles: true }));
}

test("list and folder contents drag notes but not folders and keep opening", () => {
    const opened: Row[] = [];
    const host = document.createElement("div");
    const list = new ResultList(host, { open: row => opened.push(row), rename: () => {}, menu: () => [], page: () => {} }, desktop);
    list.render({ rows: [folder, note], selected: undefined, page: 0, notes: 1, hasNext: false, empty: "Empty", paths: false });
    const rows = list.element.querySelectorAll<HTMLElement>(".notes-row");
    expect(rows[0]!.draggable).toBe(false);
    assertDrag(rows[1]!);
    rows[1]!.click();
    expect(opened).toEqual([note]);
    const menu = rows[1]!.querySelector<HTMLElement>(".notes-row-more")!;
    expect(drag(rows[1]!, menu).defaultPrevented).toBe(true);
    expect(starts).toHaveLength(1);

    const page = new FolderPage("folder", { rename: () => {}, intro: () => {}, open: row => opened.push(row), move: () => {} }, desktop);
    page.render({ title: "Harbor", introduction: "", contents: [folder, note] });
    const buttons = page.element.querySelectorAll<HTMLButtonElement>("button");
    expect(buttons[0]!.draggable).toBe(false);
    assertDrag(buttons[1]!);
    buttons[1]!.click();
    expect(opened).toEqual([note, note]);
    expect(ends).toHaveLength(2);
});

test("tree and pinned notes use the note ID rather than the pin ID", async () => {
    const api = {
        library: async (action: string) => action === "pins"
            ? [{ id: "pin-1", title: note.title, kind: "note", value: note.id }, { id: "pin-2", title: folder.title, kind: "folder", value: folder.id }, { id: "pin-3", title: "Search", kind: "search", value: "{}" }]
            : [],
    } as unknown as NotesApi;
    const opened: Row[] = [];
    const drops: unknown[] = [];
    const tree = new Tree(api, document.createElement("div"), {
        view: () => ({ folder: "", selected: undefined, chain: [{ id: "", title: "Notes" }], rows: [folder, note], tags: [] }),
        open: row => opened.push(row), nav: () => {}, select: () => {}, tag: () => {}, pin: () => {}, menu: () => [], pinMenu: () => [], rename: () => {}, foldersChanged: () => {}, modeChanged: () => {}, home: () => {}, drop: (items, to) => drops.push([items, to]), remove: () => {}, error: error => { throw error; },
    }, desktop);
    await tree.render();
    const line = tree.element.querySelector<HTMLElement>('[data-key="note / 1"]')!;
    expect(tree.element.querySelector<HTMLElement>('[data-key="folder"]')!.draggable).toBe(true);
    assertDrag(line);
    const items = tree.element.querySelector<HTMLElement>(".notes-tree-items")!;
    const over = (type: string, target: string): Event => {
        const event = new window.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: { types: ["application/x-vera-item"], getData: (type: string) => type === "application/x-vera-item" ? JSON.stringify({ type: "notes.note", id: note.id }) : "" } });
        items.querySelector<HTMLElement>(`[data-key="${target}"]`)!.dispatchEvent(event);
        return event;
    };
    expect(over("dragover", "folder").defaultPrevented).toBe(true);
    over("drop", "folder");
    expect(drops).toEqual([[[{ kind: "note", id: note.id, from: note.parent }], "folder"]]);
    line.click();
    expect(opened).toEqual([note]);
    tree.element.querySelector<HTMLButtonElement>('[role="tab"][data-value="pins"]')!.click();
    await tree.render();
    const pin = tree.element.querySelector<HTMLElement>('[data-key="pin-1"]')!;
    assertDrag(pin);
    expect(tree.element.querySelector<HTMLElement>('[data-key="pin-2"]')!.draggable).toBe(false);
    expect(tree.element.querySelector<HTMLElement>('[data-key="pin-3"]')!.draggable).toBe(false);
    expect(ends).toHaveLength(2);
});

test("a declined drag is cancelled and forwards its end event", () => {
    accepts = false;
    const page = new FolderPage("", { rename: () => {}, intro: () => {}, open: () => {}, move: () => {} }, desktop);
    page.render({ title: "Notes", introduction: "", contents: [note] });
    const node = page.element.querySelector<HTMLElement>("button")!;
    expect(drag(node).defaultPrevented).toBe(true);
    const end = new window.Event("dragend", { bubbles: true }) as DragEvent;
    node.dispatchEvent(end);
    expect(ends).toEqual([end]);
});
