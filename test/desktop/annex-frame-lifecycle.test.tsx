import { expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { installDOM } from "../../packages/notes/test/dom.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { AnnexFrame } from "../../clients/ui/src/views/AnnexFrame.tsx";
import { initialWorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

const annex = { ok: true as const, url: "http://127.0.0.1:8090/", pages: [] };

function fixture() {
    const restore = installDOM();
    const previousActEnvironment = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    Object.defineProperty(window, "veraDesktop", {
        configurable: true,
        value: { verifyAnnexFrame: async () => undefined },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const commands = new CommandRegistry();
    return {
        async render(entry: string, visible = true, round = 0) {
            await act(async () => {
                root.render(
                    <WorkbenchContext.Provider value={{} as WorkbenchApi}>
                        <RouterProvider
                            commands={commands}
                            layoutDispatch={() => {}}
                            loaded
                            workbench={initialWorkbenchState()}
                            restoredSessionId={undefined}
                            dispatchWorkbench={() => {}}
                            getWorkbench={() => initialWorkbenchState()}
                            proposeWorkbench={() => initialWorkbenchState()}
                        >
                            <AnnexFrame annex={annex} entry={entry} title="Source" path="/x/vera.notes-source/source" visible={visible} eligible round={round} />
                        </RouterProvider>
                    </WorkbenchContext.Provider>,
                );
            });
            const frame = container.querySelector("iframe");
            if (frame === null) throw new Error("Missing annex frame");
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

test("@core a new annex entry replaces the old theme registration and falls back", async () => {
    const f = fixture();
    try {
        const first = await f.render("/x/vera.notes-source/source?id=a");
        expect(first.hasAttribute("data-annex-theme-pending")).toBe(true);
        const second = await f.render("/x/vera.notes-source/source?id=b");
        expect(second).not.toBe(first);
        expect(first.hasAttribute("data-annex-theme-pending")).toBe(false);
        expect(second.hasAttribute("data-annex-theme-pending")).toBe(true);
        await delay(350);
        expect(second.hasAttribute("data-annex-theme-pending")).toBe(false);
    } finally {
        await f.cleanup();
    }
});

test("a theme switch after an entry change reaches only the new frame", async () => {
    const f = fixture();
    try {
        const first = await f.render("/x/vera.notes-source/source?id=a");
        const second = await f.render("/x/vera.notes-source/source?id=b");
        const oldPosts: unknown[] = [];
        const newPosts: unknown[] = [];
        first.contentWindow!.postMessage = (message: unknown) => { oldPosts.push(message); };
        second.contentWindow!.postMessage = (message: unknown) => { newPosts.push(message); };
        document.documentElement.style.setProperty("--vera-surface", "#123456");
        await delay(80);
        expect(oldPosts).toEqual([]);
        expect(newPosts).toContainEqual(expect.objectContaining({
            channel: "vera-annex-theme-v1",
            kind: "theme",
            tokens: expect.objectContaining({ "--vera-surface": "#123456" }),
        }));
    } finally {
        await f.cleanup();
    }
});

test("an entry changed while hidden gets a theme when shown", async () => {
    const f = fixture();
    try {
        await f.render("/x/vera.notes-source/source?id=a", false);
        const second = await f.render("/x/vera.notes-source/source?id=b", false);
        expect(second.hasAttribute("data-annex-theme-pending")).toBe(false);
        expect(await f.render("/x/vera.notes-source/source?id=b", true)).toBe(second);
        expect(second.hasAttribute("data-annex-theme-pending")).toBe(true);
        await delay(350);
        expect(second.hasAttribute("data-annex-theme-pending")).toBe(false);
    } finally {
        await f.cleanup();
    }
});

test("a reload replaces the frame and keeps the fallback", async () => {
    const f = fixture();
    try {
        const first = await f.render("/x/vera.notes-source/source?id=a", true, 0);
        const second = await f.render("/x/vera.notes-source/source?id=a", true, 1);
        expect(second).not.toBe(first);
        expect(first.hasAttribute("data-annex-theme-pending")).toBe(false);
        expect(second.hasAttribute("data-annex-theme-pending")).toBe(true);
        await delay(350);
        expect(second.hasAttribute("data-annex-theme-pending")).toBe(false);
    } finally {
        await f.cleanup();
    }
});
