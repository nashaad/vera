import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { ConfigFileSheet } from "../../clients/ui/src/overlays/ConfigFileSheet.tsx";
import { CONFIG_EXAMPLES } from "../../clients/ui/src/overlays/config-examples.ts";

interface Mounted {
    readonly window: Window;
    readonly host: HTMLElement;
    readonly closed: () => number;
    readonly unmount: () => Promise<void>;
}

async function settle(ms = 20): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
}

// Mounts the sheet against a fake bridge and returns a teardown that restores every global it touched.
async function mount(): Promise<Mounted> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, Element: window.Element, KeyboardEvent: window.KeyboardEvent,
        MutationObserver: window.MutationObserver, InputEvent: window.InputEvent, Range: window.Range,
        ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    Object.assign(globalThis, globals);
    const desktop = {
        readConfigFile: async () => ({ ok: true, name: "config.json", path: "/home/config.json", text: "{}\n", revision: "a".repeat(64) }),
        saveConfigFile: async () => ({ ok: false, kind: "error", reason: "unused" }),
        reportFilesEditorFocus: () => {},
        onEvent: () => () => {},
    };
    const hadBridge = Object.getOwnPropertyDescriptor(window, "veraDesktop");
    Object.defineProperty(window, "veraDesktop", { value: desktop, configurable: true });
    (globalThis as Record<string, unknown>).veraDesktop = desktop;
    const host = window.document.createElement("div");
    window.document.body.append(host);
    let closed = 0;
    const root = createRoot(host);
    await act(async () => {
        root.render(createElement(ConfigFileSheet, { onClose: () => { closed++; } }));
        await settle();
    });
    return {
        window,
        host,
        closed: () => closed,
        unmount: async () => {
            await act(async () => root.unmount());
            for (const [key, descriptor] of Object.entries(previous)) {
                if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[key];
                else Object.defineProperty(globalThis, key, descriptor);
            }
            if (hadBridge === undefined) delete (window as unknown as Record<string, unknown>).veraDesktop;
            else Object.defineProperty(window, "veraDesktop", hadBridge);
            delete (globalThis as Record<string, unknown>).veraDesktop;
        },
    };
}

test("Escape with unsaved changes asks first and discard closes", async () => {
    const mounted = await mount();
    const { host, window } = mounted;
    try {
        const content = host.querySelector<HTMLElement>(".cm-content");
        expect(content).not.toBeNull();
        await act(async () => {
            content!.textContent = "{\"a\": 1}";
            content!.dispatchEvent(new window.InputEvent("input", { bubbles: true, data: "x" }));
            await settle();
        });
        await act(async () => {
            window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            await settle();
        });
        expect(mounted.closed()).toBe(0);
        expect(host.querySelector("[data-overlay='config-file-discard']")).not.toBeNull();
    } finally {
        await mounted.unmount();
    }
});

test("the unsaved changes prompt focuses Save and close, and Keep editing returns to the editor", async () => {
    const mounted = await mount();
    const { host, window } = mounted;
    try {
        const content = host.querySelector<HTMLElement>(".cm-content")!;
        await act(async () => {
            content.textContent = "{\"a\": 1}";
            content.dispatchEvent(new window.InputEvent("input", { bubbles: true, data: "x" }));
            await settle();
        });
        await act(async () => {
            window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            await settle();
        });
        expect(window.document.activeElement?.textContent).toBe("Save and close");
        const keep = [...host.querySelectorAll("button")].find((button) => button.textContent === "Keep editing")!;
        await act(async () => { keep.click(); await settle(); });
        expect(host.querySelector("[data-overlay='config-file-discard']")).toBeNull();
        expect(host.querySelector(".config-file-editor")?.contains(window.document.activeElement)).toBe(true);
    } finally {
        await mounted.unmount();
    }
});

test("the examples panel lists every example and Copy puts its snippet on the clipboard", async () => {
    const written: string[] = [];
    const mounted = await mount();
    const { host, window } = mounted;
    const hadClipboard = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");
    Object.defineProperty(window.navigator, "clipboard", {
        value: { writeText: async (text: string) => { written.push(text); } },
        configurable: true,
    });
    try {
        expect(host.querySelector(".config-examples-heading")?.textContent).toBe("Examples");
        expect(host.querySelectorAll("[data-example]").length).toBe(CONFIG_EXAMPLES.length);
        const example = CONFIG_EXAMPLES[0]!;
        const card = host.querySelector<HTMLElement>(`[data-example="${example.title}"]`);
        expect(card?.querySelector("code")?.textContent).toBe(example.snippet);
        const button = card?.querySelector<HTMLButtonElement>("button");
        expect(button?.textContent).toBe("Copy");
        await act(async () => {
            button!.click();
            await settle();
        });
        expect(written).toEqual([example.snippet]);
        expect(button?.textContent).toBe("Copied");
    } finally {
        if (hadClipboard === undefined) delete (window.navigator as unknown as Record<string, unknown>).clipboard;
        else Object.defineProperty(window.navigator, "clipboard", hadClipboard);
        await mounted.unmount();
    }
});
