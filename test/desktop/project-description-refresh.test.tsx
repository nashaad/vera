import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { notifyProjectChanged } from "../../clients/ui/src/projects/projectChanges.ts";
import { useProjectDescription, type ProjectDescriptionModel } from "../../clients/ui/src/projects/useProjectDescription.ts";

let model: ProjectDescriptionModel | undefined;

function Fixture() {
    model = useProjectDescription("project-1");
    return null;
}

test("@core a project change re-reads the description and keeps it on screen while it loads", async () => {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        Node: window.Node,
        Element: window.Element,
        HTMLElement: window.HTMLElement,
        Event: window.Event,
        MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const reads: string[] = [];
    let text = "Goals\nfirst";
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        projects: async (name: string) => {
            if (name !== "get-description") return { ok: false, reason: "unexpected" };
            reads.push(text);
            return { ok: true, value: { text, version: "v1", updated_at: Date.now() } };
        },
    } });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => root.render(<Fixture />));
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(reads.length).toBe(1);
        expect(model?.description.text).toBe("Goals\nfirst");

        text = "Goals\nsecond";
        await act(async () => {
            notifyProjectChanged("project-1");
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(reads.length).toBe(2);
        expect(model?.description.text).toBe("Goals\nsecond");

        await act(async () => {
            notifyProjectChanged("project-2");
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(reads.length).toBe(2);
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, descriptor);
        }
    }
});
