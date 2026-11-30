import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { redo, undo } from "@codemirror/commands";
import { forceParsing } from "@codemirror/language";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { applyRemoteChange, getText, mountEditor, type EditorOptions } from "../src";
import { installDOM } from "./dom";

let restoreDOM: () => void;
let views: EditorView[];

beforeEach(() => {
    restoreDOM = installDOM();
    views = [];
});

afterEach(() => {
    for (const view of views) view.destroy();
    restoreDOM();
});

function editor(text: string, options: Omit<EditorOptions, "text"> = {}): EditorView {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = mountEditor(parent, { ...options, text });
    views.push(view);
    expect(forceParsing(view, view.state.doc.length, 2000)).toBe(true);
    return view;
}

function grid(view: EditorView): HTMLElement {
    const result = view.dom.querySelector<HTMLElement>(".cm-note-table-grid");
    expect(result).not.toBeNull();
    return result!;
}

function cells(view: EditorView): HTMLElement[] {
    return Array.from(grid(view).querySelectorAll<HTMLElement>("th, td"));
}

function focusCell(view: EditorView, index: number): HTMLInputElement {
    const cell = cells(view)[index];
    expect(cell).toBeDefined();
    cell!.click();
    const input = grid(view).querySelector<HTMLInputElement>(".cm-note-table-input");
    expect(input).not.toBeNull();
    return input!;
}

function change(input: HTMLInputElement, value: string): void {
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function press(input: HTMLElement, key: string, options: KeyboardEventInit = {}): void {
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
}

function button(view: EditorView, label: string): HTMLButtonElement {
    const found = Array.from(grid(view).querySelectorAll<HTMLButtonElement>("button"))
        .find(item => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === label);
    expect(found).toBeDefined();
    return found!;
}

const raw = "intro\n\n| Name | Count |\n| --- | --- |\n| crow | 2 |\n| nest | 3 |\n\nafter\n";

describe("notes table grid", () => {
    test("renders a top-level table without changing its text", () => {
        const view = editor(raw);
        expect(grid(view).querySelector("table")).not.toBeNull();
        expect(cells(view).map(cell => cell.textContent?.trim())).toEqual(["Name", "Count", "crow", "2", "nest", "3"]);
        expect(getText(view)).toBe(raw);
    });

    test("keeps nested, oversized and extra-cell tables as source", () => {
        const columns = (count: number, value: string) => `| ${Array(count).fill(value).join(" | ")} |`;
        const fixtures = [
            "> | a | b |\n> | --- | --- |\n> | c | d |",
            "- item\n\n  | a | b |\n  | --- | --- |\n  | c | d |",
            `| a | b |\n| --- | --- |\n| c | d | extra |`,
            `${columns(31, "a")}\n${columns(31, "---")}\n${columns(31, "b")}`,
            `| a |\n| --- |\n${Array(201).fill("| b |").join("\n")}`,
        ];
        for (const table of fixtures) {
            const text = `intro\n\n${table}\n\nafter`;
            const view = editor(text);
            expect(view.dom.querySelector(".cm-note-table-grid")).toBeNull();
            expect(getText(view)).toBe(text);
        }
    });

    test("source mode leaves markdown visible and read-only shows a noneditable grid", () => {
        const source = editor(raw, { source: true });
        expect(source.dom.querySelector(".cm-note-table-grid")).toBeNull();
        expect(getText(source)).toBe(raw);
        const locked = editor(raw, { readOnly: true });
        expect(grid(locked).querySelector("table")).not.toBeNull();
        cells(locked)[2]!.click();
        expect(grid(locked).querySelector(".cm-note-table-input")).toBeNull();
        expect(getText(locked)).toBe(raw);
    });

    test("switching to read-only removes active grid editing and restores it when editable", () => {
        const editability = new Compartment();
        const view = editor(raw, { extensions: [Prec.high(editability.of([]))] });
        const input = focusCell(view, 2);
        view.dispatch({ effects: editability.reconfigure([EditorState.readOnly.of(true), EditorView.editable.of(false)]) });
        expect(view.state.readOnly).toBe(true);
        expect(view.dom.querySelector(".cm-note-table-input") === null).toBe(true);
        input.value = "mutated";
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
        expect(getText(view)).toBe(raw);
        view.dispatch({ effects: editability.reconfigure([]) });
        expect(focusCell(view, 2).value).toBe("crow");
    });

    test("edits only the cell content and preserves CRLF, padding, escaped pipes and block id", () => {
        const text = "intro\r\n\r\n  A  | B\r\n :---: | ---:  \r\n  crow\\|map  |  2 \r\n^table-id\r\n\r\nafter\r\n";
        const view = editor(text);
        const input = focusCell(view, 2);
        expect(input.value).toBe("crow|map");
        change(input, "nest|chart");
        expect(getText(view)).toBe(text.replace("crow\\|map", "nest\\|chart"));
    });

    test("fills a missing cell without rewriting the existing row", () => {
        const text = "intro\n\n| a | b | c |\n| --- | --- | --- |\n| crow |\n\nafter";
        const view = editor(text);
        expect(cells(view)).toHaveLength(6);
        change(focusCell(view, 5), "nest");
        const result = getText(view);
        expect(result.startsWith("intro\n\n| a | b | c |\n| --- | --- | --- |\n| crow |")).toBe(true);
        expect(result.endsWith("\n\nafter")).toBe(true);
        expect(result).toContain("nest");
        expect(cells(view)[5]?.textContent).toContain("nest");
    });

    test("ArrowDown enters a table from adjacent text", () => {
        const view = editor(raw);
        view.dispatch({ selection: { anchor: raw.indexOf("\n") + 1 } });
        view.focus();
        view.contentDOM.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
        expect(view.dom.querySelector("tr .cm-note-table-input:focus") !== null).toBe(true);
    });

    test("Tab, Shift+Tab and Enter navigate cells", () => {
        const view = editor(raw);
        let input = focusCell(view, 2);
        press(input, "Tab");
        input = grid(view).querySelector<HTMLInputElement>(".cm-note-table-input")!;
        expect(input.value).toBe("2");
        press(input, "Tab", { shiftKey: true });
        input = grid(view).querySelector<HTMLInputElement>(".cm-note-table-input")!;
        expect(input.value).toBe("crow");
        press(input, "Enter");
        expect(grid(view).querySelector<HTMLInputElement>(".cm-note-table-input")?.value).toBe("nest");
    });

    test("Alt+F10 focuses the table toolbar", () => {
        const view = editor(raw);
        press(focusCell(view, 2), "F10", { altKey: true });
        expect(document.activeElement === button(view, "Add row")).toBe(true);
    });

    test("Tab from the last cell adds a body row", () => {
        const view = editor(raw);
        press(focusCell(view, 5), "Tab");
        expect(cells(view)).toHaveLength(8);
        expect(grid(view).querySelector(".cm-note-table-input")).not.toBeNull();
        expect(getText(view)).toContain("| nest | 3 |\n");
    });

    test("Tab at the row limit adds the row and reveals the source", () => {
        const text = `intro\n\n| a |\n| --- |\n${Array(199).fill("| x |").join("\n")}\n\nafter`;
        const view = editor(text);
        press(focusCell(view, 199), "Tab");
        expect(getText(view)).toBe(text.replace("\n\nafter", "\n|  |\n\nafter"));
        expect(view.dom.querySelector(".cm-note-table-grid") === null).toBe(true);
    });

    test("adding a column at the limit reveals its source", () => {
        const text = `intro\n\n| ${Array(30).fill("a").join(" | ")} |\n| ${Array(30).fill("---").join(" | ")} |\n\nafter`;
        const view = editor(text);
        focusCell(view, 29);
        button(view, "Add column").click();
        expect(getText(view)).not.toBe(text);
        expect(view.dom.querySelector(".cm-note-table-grid") === null).toBe(true);
    });

    test("toolbar adds and deletes rows and columns", () => {
        const view = editor(raw);
        focusCell(view, 2);
        button(view, "Add row").click();
        expect(cells(view)).toHaveLength(8);
        button(view, "Delete row").click();
        expect(cells(view)).toHaveLength(6);
        button(view, "Add column").click();
        expect(cells(view)).toHaveLength(9);
        button(view, "Delete column").click();
        expect(cells(view)).toHaveLength(6);
    });

    test("alignment changes only the selected delimiter cell", () => {
        const text = "intro\n\n| a | b |\n| --- | --- |\n| crow | nest |\n\nafter";
        const view = editor(text);
        focusCell(view, 3);
        button(view, "Align center").click();
        const result = getText(view);
        expect(result).toMatch(/^intro\n\n\| a \| b \|\n\| --- \|\s*:---+:\s*\|\n\| crow \| nest \|\n\nafter$/);
    });

    test("Edit source reveals the table until selection leaves it", () => {
        const view = editor(raw);
        focusCell(view, 2);
        button(view, "Edit source").click();
        expect(view.dom.querySelector(".cm-note-table-grid")).toBeNull();
        expect(getText(view)).toBe(raw);
        view.dispatch({ selection: { anchor: 0 } });
        expect(grid(view).querySelector("table")).not.toBeNull();
    });

    test("Edit source reveals a table when the editor selection is already in the cell", () => {
        const view = editor(raw);
        view.dispatch({ selection: { anchor: raw.indexOf("crow") } });
        focusCell(view, 2);
        button(view, "Edit source").click();
        expect(view.dom.querySelector(".cm-note-table-grid")).toBeNull();
        expect(getText(view)).toBe(raw);
    });

    test("remote edits preserve focus and caret in another cell", () => {
        const view = editor(raw);
        const input = focusCell(view, 2);
        input.focus();
        input.setSelectionRange(2, 2);
        const position = getText(view).indexOf("nest");
        applyRemoteChange(view, [{ from: position, to: position + 4, insert: "roost" }]);
        const current = grid(view).querySelector<HTMLInputElement>(".cm-note-table-input");
        expect(document.activeElement).toBe(current);
        expect(current?.value).toBe("crow");
        expect(current?.selectionStart).toBe(2);
        expect(getText(view)).toBe(raw.replace("nest", "roost"));
    });

    test("a remote edit in the focused cell maps the caret", () => {
        const view = editor(raw);
        const input = focusCell(view, 2);
        input.setSelectionRange(3, 3);
        const position = getText(view).indexOf("crow");
        applyRemoteChange(view, [{ from: position, to: position, insert: "black " }]);
        expect(document.activeElement).toBe(input);
        expect(input.value).toBe("black crow");
        expect(input.selectionStart).toBe(9);
    });

    test("a remote deletion of the table returns focus to the text", async () => {
        const view = editor(raw);
        focusCell(view, 2);
        const from = raw.indexOf("| Name");
        const to = raw.indexOf("\n\nafter");
        applyRemoteChange(view, [{ from, to, insert: "" }]);
        await Promise.resolve();
        expect(view.dom.querySelector(".cm-note-table-grid")).toBeNull();
        expect(document.activeElement === view.contentDOM).toBe(true);
        expect(view.state.selection.main.head).toBe(from);
    });

    test("a remote deletion of the focused row returns focus to nearby text", async () => {
        const view = editor(raw);
        focusCell(view, 4);
        const from = raw.indexOf("| nest");
        const to = from + "| nest | 3 |".length;
        applyRemoteChange(view, [{ from, to, insert: "" }]);
        await Promise.resolve();
        expect(document.activeElement === view.contentDOM).toBe(true);
        const lastRowEnd = getText(view).indexOf("| crow | 2 |") + "| crow | 2 |".length;
        expect(view.state.selection.main.head).toBe(lastRowEnd + 1);
    });

    test("a remote deletion of the focused column returns focus to nearby text", async () => {
        const view = editor(raw);
        focusCell(view, 5);
        const changes = [" Name | Count", " --- | ---", " crow | 2", " nest | 3"].map(part => {
            const start = raw.indexOf(part) + part.indexOf(" | ");
            return { from: start, to: start + part.slice(part.indexOf(" | ")).length, insert: "" };
        });
        applyRemoteChange(view, changes);
        await Promise.resolve();
        expect(document.activeElement === view.contentDOM).toBe(true);
        const tableEnd = getText(view).indexOf("\n\nafter");
        expect(view.state.selection.main.head).toBe(tableEnd + 1);
    });

    test("undo and redo restore cell edits without undoing remote changes", () => {
        const view = editor(raw);
        change(focusCell(view, 2), "raven");
        const position = getText(view).indexOf("nest");
        applyRemoteChange(view, [{ from: position, to: position + 4, insert: "roost" }]);
        expect(undo(view)).toBe(true);
        expect(getText(view)).toBe(raw.replace("nest", "roost"));
        expect(redo(view)).toBe(true);
        expect(getText(view)).toBe(raw.replace("crow", "raven").replace("nest", "roost"));
    });

    test("composition commits once at its end", () => {
        const changes: string[] = [];
        const view = editor(raw, { onChange: text => changes.push(text) });
        const input = focusCell(view, 2);
        input.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true }));
        change(input, "鴉");
        expect(getText(view)).toBe(raw);
        expect(changes).toHaveLength(0);
        input.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "鴉" }));
        expect(getText(view)).toBe(raw.replace("crow", "鴉"));
        expect(changes).toHaveLength(1);
    });
});
