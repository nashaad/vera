import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { SearchProvidersState } from "../../clients/ui/src/protocol/bridge.ts";
import { ContextMenu } from "../../clients/ui/src/workbench/ContextMenu.tsx";
import {
    SearchProviderKeyForm,
    SearchProvidersSection,
} from "../../clients/ui/src/pages/settings/SearchProvidersSection.tsx";

function installDom(): { window: Window; restore: () => void } {
    const window = new Window({ url: "https://example.test/" });
    const globals = {
        window, document: window.document, navigator: window.navigator,
        Node: window.Node, Element: window.Element, HTMLElement: window.HTMLElement,
        HTMLButtonElement: window.HTMLButtonElement, HTMLInputElement: window.HTMLInputElement,
        Event: window.Event, KeyboardEvent: window.KeyboardEvent,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    return {
        window,
        restore: () => {
            for (const [key, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

function providerState(): SearchProvidersState {
    return {
        providers: [
            {
                id: "brave", label: "Brave", requiresKey: true, keyEnv: "BRAVE_API_KEY",
                enabled: true, keySource: "saved", removable: true,
            },
            {
                id: "exa", label: "Exa", requiresKey: true, keyEnv: "EXA_API_KEY",
                enabled: true, keySource: "saved", removable: true,
            },
        ],
        available: [],
        hostRunning: true,
        keySourcesReported: true,
    };
}

function menuItem(window: Window, label: string): HTMLElement {
    const text = [...window.document.querySelectorAll(".menu-label")]
        .find((element) => element.textContent?.trim() === label);
    const item = text?.closest('[role="menuitem"]');
    if (item === undefined || item === null) throw new Error(`No ${label} menu item`);
    return item as unknown as HTMLElement;
}

async function renderSection(window: Window): Promise<{ container: HTMLElement; root: { unmount: () => void } }> {
    const state = providerState();
    Object.defineProperty(window, "veraDesktop", {
        configurable: true,
        value: {
            readSearchProviders: async () => ({ ok: true, state }),
            changeSearchProviders: async () => ({ ok: true, state }),
            verifySearchProvider: async () => ({ ok: true, count: 8 }),
        },
    });
    const { createRoot } = await import("react-dom/client");
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);
    await act(async () => { root.render(<SearchProvidersSection />); });
    if (!container.textContent?.includes("Brave")) throw new Error("The section did not load");
    return { container, root };
}

test("menu check columns appear only when the menu has checkable items", async () => {
    const dom = installDom();
    let root: { render: (node: React.ReactNode) => void; unmount: () => void } | undefined;
    try {
        const { createRoot } = await import("react-dom/client");
        const container = dom.window.document.createElement("div");
        dom.window.document.body.appendChild(container);
        root = createRoot(container as unknown as HTMLElement);
        const renderMenu = (checkable: boolean) => (
            <ContextMenu
                entries={[
                    { kind: "item", label: "First", command: "first" },
                    { kind: "separator" },
                    { kind: "item", label: "Second", command: "second", ...(checkable ? { checked: false } : {}) },
                    { kind: "item", label: "Third", command: "third", ...(checkable ? { checked: true } : {}) },
                ]}
                x={20}
                y={20}
                onRun={() => {}}
                onClose={() => {}}
            />
        );
        await act(async () => { root!.render(renderMenu(false)); });
        expect(dom.window.document.querySelectorAll(".menu-check")).toHaveLength(0);
        await act(async () => { root!.render(renderMenu(true)); });
        const items = dom.window.document.querySelectorAll(".menu-item");
        expect(items).toHaveLength(3);
        for (const item of items) expect(item.querySelectorAll(".menu-check")).toHaveLength(1);
        expect(items[1]!.getAttribute("aria-checked")).toBe("false");
        expect(items[2]!.getAttribute("aria-checked")).toBe("true");
        expect(items[2]!.querySelector(".menu-check svg")).not.toBeNull();
    } finally {
        if (root !== undefined) await act(async () => { root!.unmount(); });
        await dom.window.happyDOM.close();
        dom.restore();
    }
});

test("focus returns to the more button after a menu action", async () => {
    const dom = installDom();
    let root: { unmount: () => void } | undefined;
    try {
        const rendered = await renderSection(dom.window);
        root = rendered.root;
        const more = rendered.container.querySelector('button[aria-label="More actions for Brave"]') as unknown as HTMLButtonElement;
        expect(more.getAttribute("aria-expanded")).toBe("false");
        more.focus();
        await act(async () => { more.click(); });
        expect(more.getAttribute("aria-expanded")).toBe("true");
        const item = menuItem(dom.window, "Move down");
        await act(async () => { item.click(); await Promise.resolve(); });
        expect(dom.window.document.activeElement).toBe(more);
    } finally {
        if (root !== undefined) await act(async () => { root!.unmount(); });
        await dom.window.happyDOM.close();
        dom.restore();
    }
});

test("a key change clears the provider's verify result", async () => {
    const dom = installDom();
    let root: { unmount: () => void } | undefined;
    try {
        const rendered = await renderSection(dom.window);
        root = rendered.root;
        const more = rendered.container.querySelector('button[aria-label="More actions for Brave"]') as unknown as HTMLButtonElement;
        more.focus();
        await act(async () => { more.click(); });
        const verify = menuItem(dom.window, "Verify");
        const menu = dom.window.document.querySelector('[role="menu"]')!;
        for (let index = 0; index < 3; index++) {
            await act(async () => { menu.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
        }
        expect(menu.getAttribute("aria-activedescendant")).toBe(verify.id);
        const describedBy = verify.getAttribute("aria-describedby");
        expect(describedBy).not.toBeNull();
        expect(dom.window.document.getElementById(describedBy!)?.textContent).toContain("may incur service charges");
        await act(async () => { verify.click(); await Promise.resolve(); });
        expect(rendered.container.textContent).toContain("8 results");

        more.focus();
        await act(async () => { more.click(); });
        await act(async () => { menuItem(dom.window, "Set key").click(); });
        expect(rendered.container.textContent).not.toContain("8 results");
        const input = rendered.container.querySelector('input[aria-label="Brave API key"]');
        expect(input).not.toBeNull();
        expect(dom.window.document.activeElement).toBe(input);
    } finally {
        if (root !== undefined) await act(async () => { root!.unmount(); });
        await dom.window.happyDOM.close();
        dom.restore();
    }
});

test("Escape in the key form stops before the surrounding page", async () => {
    const dom = installDom();
    let root: { unmount: () => void } | undefined;
    try {
        const { createRoot } = await import("react-dom/client");
        const container = dom.window.document.createElement("div");
        dom.window.document.body.appendChild(container);
        root = createRoot(container as unknown as HTMLElement);
        let cancelled = 0;
        let bubbled = 0;
        await act(async () => {
            root!.render(
                <div onKeyDown={() => { bubbled++; }}>
                    <SearchProviderKeyForm
                        label="Brave"
                        value=""
                        busy={false}
                        onChange={() => {}}
                        onSave={() => {}}
                        onCancel={() => { cancelled++; }}
                    />
                </div>,
            );
        });
        const input = container.querySelector('input[aria-label="Brave API key"]') as unknown as HTMLInputElement;
        input.focus();
        await act(async () => {
            input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        });
        expect(cancelled).toBe(1);
        expect(bubbled).toBe(0);
        const cancel = [...container.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!;
        cancel.focus();
        await act(async () => {
            cancel.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        });
        expect(cancelled).toBe(2);
        expect(bubbled).toBe(0);
    } finally {
        if (root !== undefined) await act(async () => { root!.unmount(); });
        await dom.window.happyDOM.close();
        dom.restore();
    }
});
