import { afterEach, beforeEach, expect, test } from "bun:test";
import { handleTableKey, type TableNavigation } from "../src/table-keys";
import { installDOM } from "./dom";

let restore: () => void;
beforeEach(() => { restore = installDOM(); });
afterEach(() => { restore(); });

test("@core table keys move between cells and leave at the edges", () => {
    const input = document.createElement("input");
    input.value = "crow";
    document.body.append(input);
    input.focus();
    const actions: string[] = [];
    const navigation: TableNavigation = {
        row: 1, column: 0, rows: 2, columns: 2,
        move: (row, column, edge) => actions.push(`move:${row},${column},${edge}`),
        addRow: () => actions.push("add"),
        leave: direction => actions.push(`leave:${direction}`),
        history: redo => actions.push(redo ? "redo" : "undo"),
        focusToolbar: () => actions.push("toolbar"),
    };
    const key = (name: string, options: KeyboardEventInit = {}) => {
        const event = new window.KeyboardEvent("keydown", { key: name, cancelable: true, ...options });
        handleTableKey(event, input, navigation);
        return event.defaultPrevented;
    };
    expect(key("Tab")).toBe(true);
    expect(actions.pop()).toBe("move:1,1,start");
    expect(key("Enter")).toBe(true);
    expect(actions.pop()).toBe("leave:after");
    input.setSelectionRange(0, 0);
    expect(key("ArrowLeft")).toBe(true);
    expect(actions.pop()).toBe("move:0,1,end");
    expect(key("z", { metaKey: true })).toBe(true);
    expect(actions.pop()).toBe("undo");
    expect(key("z", { metaKey: true, shiftKey: true })).toBe(true);
    expect(actions.pop()).toBe("redo");
    expect(key("Escape")).toBe(true);
    expect(actions.pop()).toBe("leave:after");
    expect(key("F10", { altKey: true })).toBe(true);
    expect(actions.pop()).toBe("toolbar");
    expect(key("F10", { altKey: true, isComposing: true })).toBe(false);
});
