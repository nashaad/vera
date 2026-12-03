import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Page, ArcEpicSummary } from "../../packages/arc/src/types.ts";
import { EpicPicker } from "../../clients/ui/src/pages/arc/EpicPicker.tsx";

test("epic pagination keeps focus inside the open menu on the last page", async () => {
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
    Object.defineProperty(window, "veraDesktop", { value: { getWindowShown: () => true } });
    let finish: ((page: Page<ArcEpicSummary>) => void) | undefined;
    const source = {
        listEpics: ({ cursor }: { cursor?: string | null } = {}) => cursor == null
            ? Promise.resolve({ items: [], nextCursor: "last" })
            : new Promise<Page<ArcEpicSummary>>((resolve) => { finish = resolve; }),
    };
    const { createRoot } = await import("react-dom/client");
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => { root.render(<EpicPicker source={source} value={null} onChange={() => {}} />); });
        const trigger = container.querySelector('button[aria-label="Epic"]') as unknown as HTMLButtonElement;
        await act(async () => { trigger.click(); });
        const next = container.querySelector('button[aria-label="Next epic choices"]') as unknown as HTMLButtonElement;
        next.focus();
        await act(async () => { next.click(); });
        expect(container.querySelector('[role="menu"]')).not.toBeNull();
        expect(window.document.activeElement?.textContent).toBe("No epic");
        await act(async () => { finish!({ items: [], nextCursor: null }); });
        expect(container.querySelector('[role="menu"]')).not.toBeNull();
        expect(next.disabled).toBe(true);
        expect(window.document.activeElement?.textContent).toBe("No epic");
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
