import { afterEach, beforeEach, expect, test } from "bun:test";
import { AccessibleMenu } from "../../../extensions/notes/browser/menu.ts";
import { showContextMenu } from "../../../extensions/notes/browser/context-menu.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

let restoreDOM: () => void;

beforeEach(() => {
    restoreDOM = installDOM();
    Object.defineProperty(document.documentElement, "clientWidth", { value: 360, configurable: true });
    Object.defineProperty(document.documentElement, "clientHeight", { value: 240, configurable: true });
    Object.defineProperty(window, "innerWidth", { value: 380, configurable: true });
});

afterEach(() => restoreDOM());

test("trigger menus align to either side and use the scrollbar-free frame", () => {
    const menu = new AccessibleMenu("Actions");
    document.body.append(menu.element);
    menu.menu.getBoundingClientRect = () => ({ width: 140, height: 80 } as DOMRect);
    menu.trigger.getBoundingClientRect = () => ({ left: 290, right: 330, top: 20, bottom: 40 } as DOMRect);
    menu.open();
    expect(menu.menu.style.left).toBe("190px");
    expect(menu.menu.style.maxWidth).toBe("344px");
    expect(menu.menu.style.width).toBe("max-content");
    expect(menu.menu.style.minWidth).toBe("0");
    menu.trigger.getBoundingClientRect = () => ({ left: 2, right: 32, top: 1, bottom: 21 } as DOMRect);
    window.dispatchEvent(new window.Event("resize"));
    expect(menu.menu.style.left).toBe("8px");
    expect(menu.menu.style.top).toBe("21px");
    menu.destroy();
});

test("paragraph menu is bounded on every edge and resizes with the frame", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const original = window.HTMLElement.prototype.getBoundingClientRect;
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 140, height: 80 } as DOMRect);
    try {
        const close = showContextMenu(container, 355, 235, [{ label: "Copy paragraph link", run: () => {} }], () => {});
        const menu = container.querySelector<HTMLElement>("[role=menu]")!;
        expect(menu.style.left).toBe("212px");
        expect(menu.style.top).toBe("152px");
        expect(menu.style.maxWidth).toBe("344px");
        expect(menu.style.width).toBe("max-content");
        Object.defineProperty(document.documentElement, "clientWidth", { value: 180, configurable: true });
        window.dispatchEvent(new window.Event("resize"));
        expect(menu.style.left).toBe("32px");
        expect(menu.style.maxWidth).toBe("164px");
        close(false);
    } finally {
        window.HTMLElement.prototype.getBoundingClientRect = original;
    }
});
