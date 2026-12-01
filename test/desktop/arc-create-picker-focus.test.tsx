import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import { ProjectPickerView } from "../../clients/ui/src/pages/arc/ProjectPicker.tsx";

test("project paging keeps focus in the open menu", async () => {
    const window = new Window({ url: "https://example.test/" });
    const globals = {
        window, document: window.document, navigator: window.navigator,
        Node: window.Node, HTMLButtonElement: window.HTMLButtonElement,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const { createRoot } = await import("react-dom/client");
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);
    let next = 0;
    try {
        await act(async () => root.render(<ArcDesktopProvider><ProjectPickerView
            desktop state={{ projects: [], cursor: null, nextCursor: "next", backCount: 0, loading: false, error: null }}
            value={null} onChange={() => {}} onBack={() => {}} onNext={() => { next++; }} onRetry={() => {}}
        /></ArcDesktopProvider>));
        const trigger = container.querySelector('button[aria-label="Project"]') as unknown as HTMLButtonElement;
        await act(async () => trigger.click());
        const nextButton = Array.from(container.querySelectorAll('[role="menuitem"]')).find((item) => item.textContent === "Next") as unknown as HTMLButtonElement;
        nextButton.focus();
        await act(async () => nextButton.click());
        expect(next).toBe(1);
        expect(window.document.activeElement?.textContent).toBe("None");
        expect(container.querySelector('[role="menu"]')).not.toBeNull();
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
