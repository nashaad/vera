import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { NotesSection } from "../../clients/ui/src/pages/settings/NotesSection.tsx";

type NotesView = "tree" | "split";

const replaced = new Map<string, PropertyDescriptor | undefined>();
let container: HTMLElement;
let root: Root;
let savedView: NotesView;

beforeEach(() => {
    savedView = "split";
    const window = new Window();
    const notesView = async (next?: NotesView): Promise<NotesView> => {
        savedView = next ?? savedView;
        return savedView;
    };
    Object.assign(window, { veraDesktop: { notesView } });
    const globals = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        replaced.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    for (const [key, descriptor] of replaced) {
        if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, descriptor);
    }
    replaced.clear();
});

async function show(visible: boolean): Promise<void> {
    await act(async () => root.render(<NotesSection visible={visible} />));
}

function shownView(): string | null | undefined {
    return container.querySelector(".notes-preview")?.getAttribute("data-view");
}

test("Settings shows a Notes view chosen elsewhere when its tab is shown again", async () => {
    await show(true);
    expect(shownView()).toBe("split");

    await show(false);
    savedView = "tree";
    await show(true);
    expect(shownView()).toBe("tree");
});
