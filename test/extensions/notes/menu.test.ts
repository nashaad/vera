import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AccessibleMenu } from "../../../extensions/notes/browser/menu.ts";
import { showContextMenu } from "../../../extensions/notes/browser/context-menu.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

let restoreDOM: () => void;
let menus: AccessibleMenu[] = [];

beforeEach(() => {
    restoreDOM = installDOM();
});

afterEach(() => {
    for (const menu of menus) menu.destroy();
    menus = [];
    restoreDOM();
});

function setup(): AccessibleMenu {
    const menu = new AccessibleMenu("Actions", { icon: "more", className: "actions" });
    menus.push(menu);
    document.body.append(menu.element);
    return menu;
}

function item(menu: AccessibleMenu, label: string, disabled = false): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.textContent = label;
    button.disabled = disabled;
    menu.menu.append(button);
    return button;
}

function key(target: Element, value: string): void {
    target.dispatchEvent(new window.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
}

describe("accessible menu", () => {
    test("aria and keyboard navigation", () => {
        const menu = setup();
        const first = item(menu, "First");
        item(menu, "Disabled", true);
        const last = item(menu, "Last");
        last.setAttribute("role", "menuitemradio");
        expect(menu.element.classList.contains("notes-menu")).toBe(true);
        expect(menu.element.classList.contains("actions")).toBe(true);
        expect(menu.trigger.className).toBe("notes-menu-trigger");
        expect(menu.menu.className).toBe("notes-menu-popup");
        expect(menu.trigger.getAttribute("aria-label")).toBe("More");
        expect(menu.trigger.textContent).toBe("");
        expect(menu.trigger.getAttribute("aria-haspopup")).toBe("menu");
        expect(menu.trigger.getAttribute("aria-expanded")).toBe("false");
        expect(menu.menu.hidden).toBe(true);
        expect(menu.trigger.querySelector("svg")?.getAttribute("stroke")).toBe("currentColor");
        key(menu.trigger, "ArrowUp");
        expect(document.activeElement).toBe(last);
        expect(menu.trigger.getAttribute("aria-expanded")).toBe("true");
        key(last, "ArrowDown");
        expect(document.activeElement).toBe(first);
        key(first, "ArrowUp");
        expect(document.activeElement).toBe(last);
        key(last, "Home");
        expect(document.activeElement).toBe(first);
        key(first, "End");
        expect(document.activeElement).toBe(last);
        key(last, "Escape");
        expect(menu.menu.hidden).toBe(true);
        expect(document.activeElement).toBe(menu.trigger);
    });

    test("upload retains visible label", () => {
        const menu = new AccessibleMenu("Upload", { icon: "upload" });
        menus.push(menu);
        expect(menu.trigger.textContent).toBe("Upload");
        expect(menu.trigger.getAttribute("aria-label")).toBe("Upload");
        expect(menu.element.contains(menu.menu)).toBe(true);
    });

    test("activation closes before action", () => {
        const menu = setup();
        const button = item(menu, "Upload");
        const input = document.createElement("input");
        input.type = "file";
        document.body.append(input);
        let activated = false;
        input.addEventListener("click", () => { activated = true; });
        button.addEventListener("click", () => {
            expect(menu.menu.hidden).toBe(true);
            expect(document.activeElement).toBe(menu.trigger);
            input.click();
        });
        menu.open();
        key(button, "Enter");
        expect(activated).toBe(true);
        menu.open();
        activated = false;
        key(button, " ");
        expect(activated).toBe(true);
    });

    test("outside interaction and destroy", () => {
        const menu = setup();
        item(menu, "First");
        const outside = document.createElement("button");
        document.body.append(outside);
        menu.trigger.click();
        outside.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
        expect(menu.menu.hidden).toBe(true);
        expect(document.activeElement).toBe(menu.trigger);
        menu.open();
        outside.focus();
        expect(menu.menu.hidden).toBe(true);
        expect(document.activeElement).toBe(outside);
        menu.open();
        menu.destroy();
        menu.trigger.click();
        expect(menu.menu.hidden).toBe(true);
    });

    test("geometry flips and tracks viewport", () => {
        const menu = setup();
        item(menu, "First");
        Object.defineProperty(document.documentElement, "clientWidth", { value: 300, configurable: true });
        Object.defineProperty(document.documentElement, "clientHeight", { value: 200, configurable: true });
        menu.trigger.getBoundingClientRect = () => ({ left: 250, right: 280, top: 170, bottom: 190 } as DOMRect);
        menu.menu.getBoundingClientRect = () => ({ width: 100, height: 80 } as DOMRect);
        menu.open();
        expect(menu.menu.style.left).toBe("180px");
        expect(menu.menu.style.top).toBe("90px");
        expect(menu.menu.style.maxWidth).toBe("284px");
        expect(menu.menu.style.maxHeight).toBe("184px");
        Object.defineProperty(document.documentElement, "clientHeight", { value: 400, configurable: true });
        window.dispatchEvent(new window.Event("resize"));
        expect(menu.menu.style.top).toBe("190px");
        menu.close(false);
        Object.defineProperty(document.documentElement, "clientHeight", { value: 200, configurable: true });
        window.dispatchEvent(new window.Event("resize"));
        expect(menu.menu.style.top).toBe("190px");
    });
});

test("paragraph menu navigates and returns focus on dismissal", () => {
    const editor = document.createElement("button");
    const container = document.createElement("div");
    document.body.append(editor, container);
    editor.focus();
    const activated: string[] = [];
    const items = [
        { label: "First", run: () => activated.push("First") },
        { label: "Last", run: () => activated.push("Last") },
    ];
    const show = () => showContextMenu(container, 10, 10, items, () => editor.focus());
    show();
    const first = container.querySelectorAll<HTMLButtonElement>("[role=menuitem]")[0]!;
    const last = container.querySelectorAll<HTMLButtonElement>("[role=menuitem]")[1]!;
    expect(document.activeElement).toBe(first);
    key(first, "End");
    expect(document.activeElement).toBe(last);
    key(last, "ArrowDown");
    expect(document.activeElement).toBe(first);
    key(first, "ArrowUp");
    expect(document.activeElement).toBe(last);
    key(last, "Home");
    expect(document.activeElement).toBe(first);
    key(first, "Enter");
    expect(activated).toEqual(["First"]);
    expect(container.querySelector("[role=menu]")).toBeNull();
    expect(document.activeElement).toBe(editor);
    show();
    key(container.querySelector("[role=menuitem]")!, "Escape");
    expect(container.querySelector("[role=menu]")).toBeNull();
    expect(document.activeElement).toBe(editor);
    show();
    document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    expect(container.querySelector("[role=menu]")).toBeNull();
    expect(document.activeElement).toBe(editor);
});
