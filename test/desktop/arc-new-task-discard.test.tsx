import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";

import { openOverlay, openedOverlay } from "../../clients/ui/src/overlays/store.ts";
import { ArcRecordSheet } from "../../clients/ui/src/pages/arc/ArcRecordSheet.tsx";
import { ArcNewTaskForm } from "../../clients/ui/src/pages/arc/NewTaskForm.tsx";

test("a New task sheet with typed text asks before it closes", async () => {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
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
    const button = (name: string) => Array.from(window.document.querySelectorAll("button"))
        .find((item) => item.textContent?.trim() === name || item.getAttribute("aria-label") === name) as unknown as HTMLButtonElement;
    const source = {
        createTask: async () => ({ ok: false as const, code: "unavailable" as const, message: "Unavailable" }),
        listProjects: async () => ({ ok: true as const, result: { items: [], nextCursor: null } }),
    };
    function Sheet() {
        const [open, setOpen] = useState(true);
        const close = () => setOpen(false);
        if (!open) return null;
        return <ArcRecordSheet title="New task" close={close}>
            <ArcNewTaskForm source={source} onCreated={() => {}} onRefresh={() => {}} onCancel={close} />
        </ArcRecordSheet>;
    }
    const form = () => window.document.querySelector('form[aria-label="New task"]');
    try {
        await act(async () => { root.render(<Sheet />); });
        const input = window.document.querySelector('input[aria-label="Task title"]') as unknown as HTMLInputElement;
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "Chart the shoals");
            input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
        });
        for (const name of ["Close", "Cancel"]) {
            await act(async () => { button(name).click(); });
            expect(window.document.body.textContent).toContain("Discard task?");
            await act(async () => { button("Keep editing").click(); });
            expect(form()).not.toBeNull();
        }
        await act(async () => { openOverlay("palette"); });
        expect(openedOverlay()).toBeUndefined();
        await act(async () => { button("Discard changes").click(); });
        expect(form()).toBeNull();
    } finally {
        await act(async () => { root.unmount(); });
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete (globalThis as Record<string, unknown>)[key];
        }
        window.close();
    }
});
