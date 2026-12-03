import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { restoreWindowFill, useWindowFillEscape, WindowFillButton } from "../../clients/ui/src/workbench/WindowFillButton.tsx";

function EscapeHandler() {
    useWindowFillEscape();
    return null;
}

test("@core Escape restores a filled pane when its live content has focus", async () => {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, Event: window.Event, KeyboardEvent: window.KeyboardEvent,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => root.render(<>
            <EscapeHandler />
            <div data-location="rightPane"><WindowFillButton /><button>Pane</button></div>
            <div data-placement="rightPane"><button>Live content</button></div>
            <div data-placement="center"><button>Center content</button></div>
        </>));
        const fill = window.document.querySelector('[aria-label="Fill window"]') as HTMLButtonElement;
        const [pane, live, center] = Array.from(window.document.querySelectorAll("button")).slice(1);
        const escape = () => window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await act(async () => { fill.click(); });
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(true);
        await act(async () => { center?.focus(); escape(); });
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(true);
        await act(async () => { live?.focus(); escape(); });
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
        await act(async () => { fill.click(); pane?.focus(); escape(); });
        expect(window.document.documentElement.hasAttribute("data-window-fill")).toBe(false);
    } finally {
        await act(async () => { restoreWindowFill(); root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
