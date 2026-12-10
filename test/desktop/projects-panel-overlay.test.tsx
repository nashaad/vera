import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";

import {
    overlayCovers,
    PROJECT_PANEL_OVERLAYS,
    SURFACE_OVERLAYS,
    type SurfaceRect,
} from "../../clients/ui/src/browser/surface-overlay.ts";

// Each test element carries its geometry in data-box="left top right bottom". data-gone removes it from layout.
const SURFACE: SurfaceRect = { left: 0, right: 100, top: 0, bottom: 100 };

let window: Window;
const previous = new Map<string, PropertyDescriptor | undefined>();
const patched: { rect?: PropertyDescriptor; rects?: PropertyDescriptor } = {};

beforeEach(() => {
    window = new Window({ url: "https://example.test" });
    const proto = window.HTMLElement.prototype;
    patched.rect = Object.getOwnPropertyDescriptor(proto, "getBoundingClientRect");
    patched.rects = Object.getOwnPropertyDescriptor(proto, "getClientRects");
    Object.defineProperty(proto, "getBoundingClientRect", {
        configurable: true,
        value(this: HTMLElement) {
            const [left = 0, top = 0, right = 0, bottom = 0] = (this.getAttribute("data-box") ?? "").split(" ").map(Number);
            return { left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top, toJSON: () => ({}) };
        },
    });
    Object.defineProperty(proto, "getClientRects", {
        configurable: true,
        value(this: HTMLElement) {
            return this.hasAttribute("data-gone") ? [] : [this.getBoundingClientRect()];
        },
    });
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        getComputedStyle: window.getComputedStyle.bind(window),
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
});

afterEach(async () => {
    const proto = window.HTMLElement.prototype;
    if (patched.rect === undefined) Reflect.deleteProperty(proto, "getBoundingClientRect");
    else Object.defineProperty(proto, "getBoundingClientRect", patched.rect);
    if (patched.rects === undefined) Reflect.deleteProperty(proto, "getClientRects");
    else Object.defineProperty(proto, "getClientRects", patched.rects);
    await window.happyDOM.close();
    for (const [key, descriptor] of previous) {
        if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, descriptor);
    }
    previous.clear();
});

function add(markup: string, attributes: Record<string, string>): void {
    const node = document.createElement("div");
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.innerHTML = markup;
    document.body.appendChild(node);
}

const COVERING = "0 0 100 100";
const OFF_SURFACE = "200 200 300 300";

test("@core an overlay that covers the surface is detected for every kind the panel hides under", () => {
    const kinds: Record<string, Record<string, string>> = {
        dialog: { role: "dialog" },
        menu: { role: "menu" },
        listbox: { role: "listbox" },
        "sheet scrim": { class: "sheet-scrim" },
        "wizard scrim": { class: "wizard-scrim" },
        popover: { "data-popover": "" },
    };
    for (const [kind, attributes] of Object.entries(kinds)) {
        document.body.innerHTML = "";
        add("", { ...attributes, "data-box": COVERING });
        expect(overlayCovers(SURFACE, PROJECT_PANEL_OVERLAYS), kind).toBe(true);
    }
});

test("@core a toast hides the panel but not the browser placeholder", () => {
    add("", { class: "toast", "data-box": COVERING });
    expect(overlayCovers(SURFACE, PROJECT_PANEL_OVERLAYS)).toBe(true);
    expect(overlayCovers(SURFACE, SURFACE_OVERLAYS)).toBe(false);
});

test("@core an overlay off the surface, hidden, or without layout does not hide it", () => {
    add("", { role: "dialog", "data-box": OFF_SURFACE });
    add("", { role: "dialog", "data-box": COVERING, style: "visibility: hidden" });
    add("", { role: "dialog", "data-box": COVERING, "data-gone": "" });
    add("", { role: "dialog" });
    expect(overlayCovers(SURFACE, PROJECT_PANEL_OVERLAYS)).toBe(false);
});
