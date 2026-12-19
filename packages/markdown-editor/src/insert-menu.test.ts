import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { EditorView } from "@codemirror/view";

const window = new Window({ url: "https://example.test/" });
const previous = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
    const globals: Record<string, unknown> = {
        window, Window: window.constructor, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window), getSelection: window.getSelection.bind(window),
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
});

afterAll(async () => {
    for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
    await window.happyDOM.close();
});

async function mount(value: string, readOnly = false, options: Record<string, boolean> = {}, sourceMode = false) {
    const { mountMarkdownEditor } = await import("./mount");
    const { insertMenu, arcInsertItems } = await import("./insert-menu");
    const parent = window.document.createElement("div") as unknown as HTMLElement;
    window.document.body.append(parent as never);
    const editor = mountMarkdownEditor(parent, {
        value, readOnly, sourceMode, extensions: [insertMenu({ items: arcInsertItems, ...options })],
    });
    const focus = { on: true };
    Object.defineProperty(editor.view, "hasFocus", { configurable: true, get: () => focus.on });
    editor.view.dispatch({});
    return { editor, parent, view: editor.view, focus };
}

const plus = (view: EditorView) => view.dom.querySelector<HTMLButtonElement>(".md-insert-plus")!;
const menu = () => window.document.querySelector(".md-insert-menu");
function fire(target: EventTarget, event: unknown) {
    target.dispatchEvent(event as Event);
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function press(key: string) {
    fire(window.document as never, new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

async function openMenu(view: EditorView) {
    plus(view).click();
    await settle();
}

const popupLoaded = () => Object.keys(require.cache).some((path) => path.endsWith("insert-menu-popup.ts"));

// Runs first: the module stays cached for the tests after it.
test("the menu module is imported on the first open and not before", async () => {
    const { view, editor } = await mount("");
    expect(popupLoaded()).toBe(false);
    await openMenu(view);
    expect(popupLoaded()).toBe(true);
    press("Escape");
    editor.destroy();
});

test("the plus shows only on an empty line that holds the cursor", async () => {
    const { view, editor } = await mount("text\n\nmore");
    view.dispatch({ selection: { anchor: 2 } });
    expect(plus(view).hidden).toBe(true);
    view.dispatch({ selection: { anchor: 5 } });
    expect(plus(view).hidden).toBe(false);
    view.dispatch({ selection: { anchor: 5, head: 8 } });
    expect(plus(view).hidden).toBe(true);
    editor.destroy();
});

test("the plus is hidden while the editor does not have focus", async () => {
    const { view, editor, focus } = await mount("");
    expect(plus(view).hidden).toBe(false);
    focus.on = false;
    view.dispatch({});
    expect(plus(view).hidden).toBe(true);
    editor.destroy();
});

test("typing while a menu opened from the plus is open closes it", async () => {
    const { view, editor } = await mount("");
    await openMenu(view);
    expect(menu()).not.toBeNull();
    typeAtEnd(view, "a");
    expect(menu()).toBeNull();
    expect(view.state.doc.toString()).toBe("a");
    editor.destroy();
});

test("a menu opened from the plus closes when the editor loses focus", async () => {
    const { view, editor, focus } = await mount("");
    await openMenu(view);
    expect(menu()).not.toBeNull();
    focus.on = false;
    view.dispatch({});
    expect(menu()).toBeNull();
    press("Enter");
    expect(view.state.doc.toString()).toBe("");
    editor.destroy();
});

test("the pointer moves the highlighted row, and Enter chooses it", async () => {
    const { view, editor } = await mount("");
    await openMenu(view);
    const rows = [...window.document.querySelectorAll(".md-insert-row")];
    fire(rows[2] as never, new window.MouseEvent("mousemove", { bubbles: true }));
    expect(rows.map((row) => row.classList.contains("picked"))).toEqual(rows.map((_, index) => index === 2));
    press("Enter");
    expect(view.state.doc.toString()).toBe("### ");
    editor.destroy();
});

test("the plus is hidden while the editor is read only", async () => {
    const { view, editor } = await mount("", true);
    expect(plus(view).hidden).toBe(true);
    editor.setReadOnly(false);
    expect(plus(view).hidden).toBe(false);
    editor.setReadOnly(true);
    expect(plus(view).hidden).toBe(true);
    editor.destroy();
});

test("arrow keys move, Enter replaces the empty line and places the caret", async () => {
    const { view, editor } = await mount("a\n\nb");
    view.dispatch({ selection: { anchor: 2 } });
    await openMenu(view);
    expect(menu()).not.toBeNull();
    press("ArrowDown");
    press("ArrowDown");
    press("Enter");
    expect(menu()).toBeNull();
    expect(editor.getValue()).toBe("a\n\n### \n\nb");
    expect(view.state.selection.main.head).toBe(7);
    editor.destroy();
});

test("a code block item puts the caret between the fences", async () => {
    const { view, editor } = await mount("");
    await openMenu(view);
    for (let step = 0; step < 8; step++) press("ArrowDown");
    press("Enter");
    expect(editor.getValue()).toBe("```\n\n```");
    expect(view.state.selection.main.head).toBe(4);
    editor.destroy();
});

test("Escape closes the menu and keeps the text", async () => {
    const { view, editor } = await mount("");
    await openMenu(view);
    press("Escape");
    expect(menu()).toBeNull();
    expect(editor.getValue()).toBe("");
    editor.destroy();
});

test("a pointer press outside closes the menu", async () => {
    const { view, editor } = await mount("");
    await openMenu(view);
    fire(window.document.body as never, new window.Event("pointerdown", { bubbles: true }));
    expect(menu()).toBeNull();
    editor.destroy();
});

test("the table grid inserts the highlighted size and Escape goes back to the menu", async () => {
    const { view, editor } = await mount("");
    await openMenu(view);
    for (let step = 0; step < 6; step++) press("ArrowDown");
    press("Enter");
    expect(window.document.querySelectorAll(".md-insert-cell")).toHaveLength(64);
    press("ArrowRight");
    press("ArrowRight");
    press("ArrowDown");
    expect(window.document.querySelector(".md-insert-grid-label")!.textContent).toBe("3 columns × 2 rows");
    expect(window.document.querySelectorAll(".md-insert-cell.on")).toHaveLength(6);
    press("Escape");
    expect(window.document.querySelector(".md-insert-grid")).toBeNull();
    expect(menu()).not.toBeNull();
    press("Enter");
    press("ArrowRight");
    press("Enter");
    expect(editor.getValue()).toBe(
        "| Column 1 | Column 2 | Column 3 | Column 4 |\n| -------- | -------- | -------- | -------- |\n|          |          |          |          |\n|          |          |          |          |",
    );
    expect(view.state.selection.main.head).toBe(2);
    expect(menu()).toBeNull();
    editor.destroy();
});

test("clicking a grid cell inserts that size", async () => {
    const { view, editor } = await mount("");
    await openMenu(view);
    for (let step = 0; step < 6; step++) press("ArrowDown");
    press("Enter");
    const cells = window.document.querySelectorAll(".md-insert-cell");
    (cells[1 * 8 + 2] as unknown as HTMLElement).click();
    expect(editor.getValue().split("\n")[0]).toBe("| Column 1 | Column 2 | Column 3 |");
    expect(editor.getValue().split("\n")).toHaveLength(4);
    editor.destroy();
});

test("closing removes the menu and its key listener", async () => {
    const { view, editor } = await mount("");
    await openMenu(view);
    press("Escape");
    expect(window.document.querySelector(".md-insert-menu")).toBeNull();
    press("Enter");
    expect(editor.getValue()).toBe("");
    editor.destroy();
});

test("openInsertMenu opens at a position and a destroyed editor leaves nothing behind", async () => {
    const { openInsertMenu } = await import("./insert-menu");
    const { view, editor, parent } = await mount("/");
    await openInsertMenu(view, 1);
    expect(menu()).not.toBeNull();
    press("Enter");
    expect(editor.getValue()).toBe("# ");
    await openInsertMenu(view, 0);
    editor.destroy();
    expect(menu()).toBeNull();
    expect(parent.querySelector(".md-insert-plus")).toBeNull();
});

// Types text at the end of the document with the cursor there, as a user would.
function typeAtEnd(view: EditorView, text: string) {
    const end = view.state.doc.length;
    view.dispatch({ changes: { from: end, insert: text }, selection: { anchor: end + text.length } });
}

async function mountSlash(value = "", sourceMode = false) {
    const mounted = await mount(value, false, { slash: true }, sourceMode);
    Object.defineProperty(mounted.view, "hasFocus", { configurable: true, get: () => true });
    return mounted;
}

const rowLabels = () => [...window.document.querySelectorAll(".md-insert-row")].map((row) => row.textContent);

test("typing a slash on an empty line opens the menu and the text after it filters", async () => {
    const { view, editor } = await mountSlash("a\n");
    typeAtEnd(view, "/");
    await settle();
    expect(rowLabels()).toHaveLength(9);
    typeAtEnd(view, "head");
    expect(rowLabels()).toEqual(["Heading 1", "Heading 2", "Heading 3"]);
    press("ArrowDown");
    press("Enter");
    expect(editor.getValue()).toBe("a\n\n## ");
    expect(menu()).toBeNull();
    editor.destroy();
});

test("the slash menu closes when the line stops matching or the caret leaves its end", async () => {
    const { view, editor } = await mountSlash("");
    typeAtEnd(view, "/");
    await settle();
    expect(menu()).not.toBeNull();
    typeAtEnd(view, " ");
    expect(menu()).toBeNull();
    view.dispatch({ changes: { from: 1, to: 2 } });
    await settle();
    expect(menu()).not.toBeNull();
    view.dispatch({ selection: { anchor: 0 } });
    expect(menu()).toBeNull();
    editor.destroy();
});

test("the slash menu closes when nothing matches", async () => {
    const { view, editor } = await mountSlash("");
    typeAtEnd(view, "/");
    await settle();
    typeAtEnd(view, "zzz");
    expect(menu()).toBeNull();
    editor.destroy();
});

test("a slash does not open the menu when the option is off or the line is not empty", async () => {
    const off = await mount("", false);
    typeAtEnd(off.view, "/");
    await settle();
    expect(menu()).toBeNull();
    off.editor.destroy();
    const text = await mountSlash("word");
    typeAtEnd(text.view, " /");
    await settle();
    expect(menu()).toBeNull();
    text.editor.destroy();
});

test("side arrows keep moving the caret in a slash menu", async () => {
    const { view, editor } = await mountSlash("");
    typeAtEnd(view, "/");
    await settle();
    const event = new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
    fire(window.document as never, event);
    expect(event.defaultPrevented).toBe(false);
    editor.destroy();
});

test("Escape closes the slash menu and typing on that line keeps it closed", async () => {
    const { view, editor } = await mountSlash("");
    typeAtEnd(view, "/");
    await settle();
    press("Escape");
    expect(menu()).toBeNull();
    typeAtEnd(view, "h");
    await settle();
    typeAtEnd(view, "ome");
    await settle();
    expect(menu()).toBeNull();
    expect(editor.getValue()).toBe("/home");
    editor.destroy();
});

test("clicking back to the end of a slash line does not open the menu", async () => {
    const { view, editor } = await mountSlash("/h\nnext");
    view.dispatch({ selection: { anchor: 0 } });
    await settle();
    view.dispatch({ selection: { anchor: 2 } });
    await settle();
    expect(menu()).toBeNull();
    view.dispatch({ changes: { from: 2, insert: "e" }, selection: { anchor: 3 } });
    await settle();
    expect(menu()).not.toBeNull();
    editor.destroy();
});

test("Enter after Escape inserts no item", async () => {
    const { view, editor } = await mountSlash("");
    typeAtEnd(view, "/");
    await settle();
    press("Escape");
    press("Enter");
    expect(editor.getValue()).toBe("/");
    editor.destroy();
});

test("deleting the slash after Escape lets a new slash open the menu", async () => {
    const { view, editor } = await mountSlash("");
    typeAtEnd(view, "/");
    await settle();
    press("Escape");
    view.dispatch({ changes: { from: 0, to: 1 } });
    await settle();
    typeAtEnd(view, "/");
    await settle();
    expect(menu()).not.toBeNull();
    editor.destroy();
});

test("a slash on another empty line opens the menu after Escape on this one", async () => {
    const { view, editor } = await mountSlash("");
    typeAtEnd(view, "/");
    await settle();
    press("Escape");
    view.dispatch({ changes: { from: 1, insert: "\n" }, selection: { anchor: 2 } });
    await settle();
    typeAtEnd(view, "/");
    await settle();
    expect(menu()).not.toBeNull();
    editor.destroy();
});

test("below puts the choice on a new line under a non-empty line", async () => {
    const { openInsertMenu } = await import("./insert-menu");
    const { view, editor } = await mount("first\nsecond");
    await openInsertMenu(view, 3, { below: true });
    press("Enter");
    expect(editor.getValue()).toBe("first\n\n# \n\nsecond");
    expect(view.state.selection.main.head).toBe(9);
    editor.destroy();
});

test("below replaces an empty line", async () => {
    const { openInsertMenu } = await import("./insert-menu");
    const { view, editor } = await mount("a\n\nb");
    await openInsertMenu(view, 2, { below: true });
    press("Enter");
    expect(editor.getValue()).toBe("a\n\n# \n\nb");
    editor.destroy();
});

test("below puts a table under a non-empty line", async () => {
    const { openInsertMenu } = await import("./insert-menu");
    const { view, editor } = await mount("intro");
    await openInsertMenu(view, 5, { below: true });
    for (let step = 0; step < 6; step++) press("ArrowDown");
    press("Enter");
    press("Enter");
    expect(editor.getValue().startsWith("intro\n\n| Column 1 |")).toBe(true);
    expect(view.state.selection.main.head).toBe(9);
    editor.destroy();
});

test("a choice keeps a blank line between it and text above or below", async () => {
    const { view, editor } = await mount("| a |\n\nafter");
    view.dispatch({ selection: { anchor: 6 } });
    await openMenu(view);
    for (let step = 0; step < 6; step++) press("ArrowDown");
    press("Enter");
    press("Enter");
    expect(editor.getValue()).toBe("| a |\n\n| Column 1 |\n| -------- |\n|          |\n\nafter");
    expect(view.state.selection.main.head).toBe(9);
    editor.destroy();
});

test("a choice between blank lines gets no extra lines", async () => {
    const { view, editor } = await mount("a\n\n\n\nb");
    view.dispatch({ selection: { anchor: 3 } });
    await openMenu(view);
    for (let step = 0; step < 6; step++) press("ArrowDown");
    press("Enter");
    press("Enter");
    expect(editor.getValue()).toBe("a\n\n| Column 1 |\n| -------- |\n|          |\n\nb");
    editor.destroy();
});

test("the open menu is placed again when the page scrolls or the window resizes", async () => {
    const { view, editor } = await mount("");
    await openMenu(view);
    const popup = menu() as unknown as HTMLElement;
    view.coordsAtPos = () => ({ left: 10, right: 10, top: 20, bottom: 38 });
    view.scrollDOM.getBoundingClientRect = () => ({ top: 0, bottom: 400, left: 0, right: 600 }) as DOMRect;
    let placed = 0;
    const measure = view.requestMeasure.bind(view);
    view.requestMeasure = (request) => {
        placed++;
        measure(request);
    };
    fire(window.document as never, new window.Event("scroll"));
    fire(window as never, new window.Event("resize"));
    fire(popup as never, new window.Event("scroll", { bubbles: false }));
    expect(placed).toBe(2);
    press("Escape");
    fire(window as never, new window.Event("resize"));
    expect(placed).toBe(2);
    editor.destroy();
});

test("the open menu closes when its line scrolls out of sight", async () => {
    const { view, editor } = await mount("");
    await openMenu(view);
    view.scrollDOM.getBoundingClientRect = () => ({ top: 0, bottom: 400, left: 0, right: 600 }) as DOMRect;
    view.coordsAtPos = () => ({ left: 10, right: 10, top: 500, bottom: 518 });
    fire(window.document as never, new window.Event("scroll"));
    await settle();
    expect(menu()).toBeNull();
    press("Enter");
    expect(editor.getValue()).toBe("");
    editor.destroy();
});

test("the menu opens above the line when there is no room below", async () => {
    const { view, editor } = await mount("");
    const heightKey = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 500 });
    try {
        view.coordsAtPos = () => ({ left: 10, right: 10, top: 300, bottom: 320 });
        await openMenu(view);
        await settle();
        expect((menu() as unknown as HTMLElement).style.top).toBe("96px");
        press("Escape");
        view.coordsAtPos = () => ({ left: 10, right: 10, top: 100, bottom: 120 });
        await openMenu(view);
        await settle();
        expect((menu() as unknown as HTMLElement).style.top).toBe("124px");
    } finally {
        if (heightKey) Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", heightKey);
        else Reflect.deleteProperty(window.HTMLElement.prototype, "offsetHeight");
    }
    press("Escape");
    editor.destroy();
});

test("there is no plus when plus is off, and group tabs show only when asked", async () => {
    const { view, editor } = await mount("", false, { plus: false, groupTabs: true });
    expect(plus(view)).toBeNull();
    const { openInsertMenu } = await import("./insert-menu");
    await openInsertMenu(view, 0);
    const tabs = [...window.document.querySelectorAll(".md-insert-tab")].map((tab) => tab.textContent);
    expect(tabs).toEqual(["Text", "List", "Advanced"]);
    press("Escape");
    editor.destroy();
    const arc = await mount("");
    await openMenu(arc.view);
    expect(window.document.querySelector(".md-insert-tab")).toBeNull();
    press("Escape");
    arc.editor.destroy();
});

test("typing a slash opens the menu in Markdown source mode too", async () => {
    const { view, editor } = await mountSlash("", true);
    typeAtEnd(view, "/ta");
    await settle();
    expect(rowLabels()).toEqual(["Table"]);
    press("Escape");
    editor.destroy();
});

test("the plus is inside the scroller, so it scrolls with the text", async () => {
    const { view, editor } = await mount("");
    expect(plus(view).parentElement).toBe(view.scrollDOM);
    editor.destroy();
});

test("replacing the document while a menu is open throws nothing", async () => {
    const errors: unknown[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
        for (const replacement of ["", "x", "a much longer document\nwith two lines\n\n\n"]) {
            for (const via of ["plus", "grid", "slash", "slashgrid"]) {
                const { view, editor } = await mountSlash(via.startsWith("slash") ? "a\n" : "text\n\nmore text here");
                if (via === "slash" || via === "slashgrid") {
                    typeAtEnd(view, "/table");
                    await settle();
                    if (via === "slashgrid") press("Enter");
                } else {
                    view.dispatch({ selection: { anchor: 5 } });
                    await openMenu(view);
                    if (via === "grid") (window.document.querySelectorAll(".md-insert-row")[6] as unknown as HTMLElement).click();
                }
                await settle();
                expect([via, menu() !== null]).toEqual([via, true]);
                press("ArrowDown");
                editor.setValue(replacement);
                await settle();
                view.dispatch({ changes: { from: 0, insert: "q" } });
                view.requestMeasure();
                window.dispatchEvent(new window.Event("resize"));
                await settle();
                expect(errors).toEqual([]);
                editor.destroy();
            }
        }
    } finally {
        console.error = originalError;
    }
});

test("a slash inside a fenced or indented code block does not open the menu", async () => {
    for (const value of ["```\ncode\n", "```\ncode\n\n"]) {
        const { view, editor } = await mountSlash(value);
        typeAtEnd(view, "/");
        await settle();
        expect([value, menu() !== null]).toEqual([value, false]);
        editor.destroy();
    }
    const { view, editor } = await mountSlash("```\ncode\n```\n");
    typeAtEnd(view, "/");
    await settle();
    expect(menu()).not.toBeNull();
    editor.destroy();
});
