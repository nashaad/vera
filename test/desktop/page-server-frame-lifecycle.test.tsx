import { expect, test } from "bun:test";
import { act } from "react";

import { installDOM } from "../dom.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { PageServerFrame } from "../../clients/ui/src/views/PageServerFrame.tsx";
import { initialWorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

const pageServer = { ok: true as const, url: "http://127.0.0.1:8090/", pages: [] };

async function fixture() {
    const restore = installDOM();
    const previousActEnvironment = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    Object.defineProperty(window, "veraDesktop", {
        configurable: true,
        value: { verifyPageServerFrame: async () => undefined },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container);
    const commands = new CommandRegistry();
    return {
        async render(entry: string, visible = true, round = 0) {
            await act(async () => {
                root.render(
                    <WorkbenchContext.Provider value={{} as WorkbenchApi}>
                        <RouterProvider
                            commands={commands}
                            loaded
                            workbench={initialWorkbenchState()}
                            restoredSessionId={undefined}
                            dispatchWorkbench={() => {}}
                            getWorkbench={() => initialWorkbenchState()}
                            proposeWorkbench={() => initialWorkbenchState()}
                        >
                            <PageServerFrame pageServer={pageServer} entry={entry} title="Notes" path="/x/vera.notes/notes" visible={visible} eligible round={round} />
                        </RouterProvider>
                    </WorkbenchContext.Provider>,
                );
            });
            const frame = container.querySelector("iframe");
            if (frame === null) throw new Error("Missing page server frame");
            return frame;
        },
        async cleanup() {
            await act(async () => root.unmount());
            container.remove();
            restore();
            if (previousActEnvironment) Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousActEnvironment);
            else Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
        },
    };
}

async function delay(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
}

test("@core a new page server entry replaces the old theme registration and falls back", async () => {
    const f = await fixture();
    try {
        const first = await f.render("/x/vera.notes/notes?id=a");
        expect(first.hasAttribute("data-page-server-theme-pending")).toBe(true);
        const second = await f.render("/x/vera.notes/notes?id=b");
        expect(second).not.toBe(first);
        expect(first.hasAttribute("data-page-server-theme-pending")).toBe(false);
        expect(second.hasAttribute("data-page-server-theme-pending")).toBe(true);
        await delay(350);
        expect(second.hasAttribute("data-page-server-theme-pending")).toBe(false);
    } finally {
        await f.cleanup();
    }
});

test("a theme switch after an entry change reaches only the new frame", async () => {
    const f = await fixture();
    try {
        const first = await f.render("/x/vera.notes/notes?id=a");
        const second = await f.render("/x/vera.notes/notes?id=b");
        const oldPosts: unknown[] = [];
        const newPosts: unknown[] = [];
        first.contentWindow!.postMessage = (message: unknown) => { oldPosts.push(message); };
        second.contentWindow!.postMessage = (message: unknown) => { newPosts.push(message); };
        document.documentElement.style.setProperty("--vera-surface", "#123456");
        await delay(80);
        expect(oldPosts).toEqual([]);
        expect(newPosts).toContainEqual(expect.objectContaining({
            channel: "vera-page-server-theme-v1",
            kind: "theme",
            tokens: expect.objectContaining({ "--vera-surface": "#123456" }),
        }));
    } finally {
        await f.cleanup();
    }
});

test("an entry changed while hidden gets a theme when shown", async () => {
    const f = await fixture();
    try {
        await f.render("/x/vera.notes/notes?id=a", false);
        const second = await f.render("/x/vera.notes/notes?id=b", false);
        expect(second.hasAttribute("data-page-server-theme-pending")).toBe(false);
        expect(await f.render("/x/vera.notes/notes?id=b", true)).toBe(second);
        expect(second.hasAttribute("data-page-server-theme-pending")).toBe(true);
        await delay(350);
        expect(second.hasAttribute("data-page-server-theme-pending")).toBe(false);
    } finally {
        await f.cleanup();
    }
});

test("Notes is told each time it is shown again, however briefly it was hidden", async () => {
    const f = await fixture();
    try {
        const frame = await f.render("/x/vera.notes/notes");
        const shown: unknown[] = [];
        frame.contentWindow!.postMessage = (message: { readonly channel?: string }) => {
            if (message.channel === "vera-notes-shown-v1") shown.push(message);
        };
        await f.render("/x/vera.notes/notes", true);
        expect(shown).toEqual([]);
        await f.render("/x/vera.notes/notes", false);
        expect(shown).toEqual([]);
        await f.render("/x/vera.notes/notes", true);
        expect(shown).toEqual([{ channel: "vera-notes-shown-v1", frame: frame.name }]);
    } finally {
        await f.cleanup();
    }
});

test("a reload replaces the frame and keeps the fallback", async () => {
    const f = await fixture();
    try {
        const first = await f.render("/x/vera.notes/notes?id=a", true, 0);
        const second = await f.render("/x/vera.notes/notes?id=a", true, 1);
        expect(second).not.toBe(first);
        expect(first.hasAttribute("data-page-server-theme-pending")).toBe(false);
        expect(second.hasAttribute("data-page-server-theme-pending")).toBe(true);
        await delay(350);
        expect(second.hasAttribute("data-page-server-theme-pending")).toBe(false);
    } finally {
        await f.cleanup();
    }
});
