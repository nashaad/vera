import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { ArcDesktopProvider } from "../../clients/ui/src/pages/arc/ArcDesktop.tsx";
import { ArcPicker, type ArcPickerChoice } from "../../clients/ui/src/pages/arc/ArcPicker.tsx";
import { EpicPicker } from "../../clients/ui/src/pages/arc/EpicPicker.tsx";

const choices: ArcPickerChoice[] = [
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta", disabled: true },
    { value: "c", label: "Crow" },
];

test("picker keyboard, selection, dismissal and nested escape", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, HTMLButtonElement: window.HTMLButtonElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const selected: string[] = [];
    let parentEscapes = 0;
    const render = async (value: string, disabled = false) => act(async () => {
        root.render(<ArcDesktopProvider><div role="dialog" onKeyDown={(event) => { if (event.key === "Escape") parentEscapes++; }}>
            <ArcPicker value={value} display="Picker" label="Group" choices={choices} disabled={disabled} title="Reason" onChange={(next) => selected.push(next)} />
        </div></ArcDesktopProvider>);
    });
    const trigger = () => container.querySelector<HTMLButtonElement>('[aria-label="Group"]')!;
    const open = async () => act(async () => { trigger().click(); });
    const key = async (name: string) => act(async () => {
        window.document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    });
    try {
        await render("");
        expect(trigger().dataset.selected).toBe("false");
        expect(trigger().classList.contains("ghost-btn")).toBe(true);
        expect(trigger().querySelector("svg")).not.toBeNull();
        await render("c");
        expect(trigger().dataset.selected).toBe("true");
        expect(trigger().title).toBe("Reason");
        await open();
        expect(window.document.activeElement?.textContent).toBe("Crow");
        await key("ArrowDown");
        expect(window.document.activeElement?.textContent).toBe("Alpha");
        await key("ArrowUp");
        expect(window.document.activeElement?.textContent).toBe("Crow");
        await key("Home");
        expect(window.document.activeElement?.textContent).toBe("Alpha");
        await key("End");
        expect(window.document.activeElement?.textContent).toBe("Crow");
        await key("Escape");
        expect(parentEscapes).toBe(0);
        expect(window.document.activeElement).toBe(trigger());
        expect(container.querySelector('[role="menu"]')).toBeNull();
        await render("missing");
        await open();
        expect(window.document.activeElement?.textContent).toBe("Alpha");
        await key("Enter");
        expect(selected).toEqual(["a"]);
        expect(window.document.activeElement).toBe(trigger());
        await open();
        await key(" ");
        expect(selected).toEqual(["a", "a"]);
        await open();
        const next = window.document.createElement("button");
        window.document.body.appendChild(next);
        await key("Tab");
        await act(async () => { next.focus(); });
        expect(container.querySelector('[role="menu"]')).toBeNull();
        expect(window.document.activeElement).toBe(next);
        await open();
        await act(async () => { window.document.body.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true })); });
        expect(container.querySelector('[role="menu"]')).toBeNull();
        await render("a", true);
        await open();
        expect(container.querySelector('[role="menu"]')).toBeNull();
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("epic picker preserves off-page selection while paging", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, HTMLButtonElement: window.HTMLButtonElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const calls: unknown[] = [];
    const source = { listEpics: async (options?: { cursor?: string | null }) => {
        calls.push(options);
        return { items: [{ key: options?.cursor ? 2 : 1, name: options?.cursor ? "Crow" : "Ship", projectName: "Voyage" }], nextCursor: options?.cursor ? null : "next" };
    } };
    try {
        await act(async () => { root.render(<EpicPicker source={source as never} value={9} selectedLabel="Elsewhere" filter onChange={() => {}} />); });
        await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Epic"]')!.click(); });
        expect(container.querySelector('[aria-checked="true"]')?.textContent).toBe("Elsewhere");
        await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Next epic choices"]')!.click(); });
        expect(calls.length).toBeGreaterThanOrEqual(2);
        expect(container.textContent).toContain("Crow (Voyage)");
        expect(container.querySelector('[aria-checked="true"]')?.textContent).toBe("Elsewhere");
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
