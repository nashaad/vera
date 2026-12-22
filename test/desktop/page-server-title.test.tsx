import { expect, test } from "bun:test";
import { act } from "react";

import { installDOM } from "../dom.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { PageServerFrame } from "../../clients/ui/src/views/PageServerFrame.tsx";
import { initialWorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { PaneTabContext, useTabTitles } from "../../clients/ui/src/workbench/tab-context.tsx";
import { distinctTabLabels } from "../../clients/ui/src/workbench/tab-labels.ts";

const pageServer = { ok: true as const, url: "http://127.0.0.1:8090/", pages: [] };
const channel = "vera-pane-context-v1";

let titles: Readonly<Record<string, string>> = {};
function Probe() {
    titles = useTabTitles();
    return null;
}

async function fixture() {
    const restore = installDOM();
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    const identity = { identity: "frame", generation: 1, documentGeneration: 1 };
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: { verifyPageServerFrame: async () => identity } });
    const container = document.createElement("div");
    document.body.append(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container);
    const commands = new CommandRegistry();
    await act(async () => {
        root.render(
            <WorkbenchContext.Provider value={{} as WorkbenchApi}>
                <RouterProvider commands={commands} loaded workbench={initialWorkbenchState()} restoredSessionId={undefined}
                    dispatchWorkbench={() => {}} getWorkbench={() => initialWorkbenchState()} proposeWorkbench={() => initialWorkbenchState()}>
                    <Probe />
                    {["tab-a", "tab-b"].map((tab) => (
                        <PaneTabContext.Provider key={tab} value={tab}>
                            <PageServerFrame pageServer={pageServer} entry={`/x/vera.whiteboard/board?id=${tab}`} title="Whiteboard" path="/x/vera.whiteboard/board" visible eligible round={0} />
                        </PaneTabContext.Provider>
                    ))}
                </RouterProvider>
            </WorkbenchContext.Provider>,
        );
    });
    const frames = [...container.querySelectorAll("iframe")];
    // Connect each frame with a token, as the page's hello reply does.
    const tokens = new Map<Element, string>();
    for (const frame of frames) {
        const posted: { kind?: string; token?: string }[] = [];
        frame.contentWindow!.postMessage = (message: { kind?: string; token?: string }) => { posted.push(message); };
        await act(async () => {
            window.dispatchEvent(new window.MessageEvent("message", { source: frame.contentWindow, origin: "http://127.0.0.1:8090", data: { channel, kind: "available" } }));
            await Promise.resolve(); await Promise.resolve();
        });
        tokens.set(frame, posted.find((message) => message.kind === "hello")!.token!);
    }
    return {
        frames,
        async title(index: number, title: unknown) {
            const frame = frames[index]!;
            await act(async () => {
                window.dispatchEvent(new window.MessageEvent("message", { source: frame.contentWindow, origin: "http://127.0.0.1:8090", data: { channel, kind: "title", token: tokens.get(frame), title } }));
                await Promise.resolve(); await Promise.resolve();
            });
        },
        async cleanup() {
            await act(async () => root.unmount());
            container.remove();
            restore();
            Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
        },
    };
}

test("@core a page's own title labels its tab, and equal titles are numbered", async () => {
    const f = await fixture();
    try {
        await f.title(0, "Roadmap sketch");
        await f.title(1, "Roadmap sketch");
        expect(titles).toEqual({ "tab-a": "Roadmap sketch", "tab-b": "Roadmap sketch" });
        const labels = distinctTabLabels(Object.entries(titles).map(([id, label]) => ({ id, label })));
        expect(labels.get("tab-b")).toBe("Roadmap sketch (2)");
    } finally {
        await f.cleanup();
    }
});

test("@core a blank title, an oversized title or a bad message leaves the page label", async () => {
    const f = await fixture();
    try {
        await f.title(0, "Plan");
        expect(titles["tab-a"]).toBe("Plan");
        await f.title(0, "  ");
        expect(titles["tab-a"]).toBeUndefined();
        await f.title(1, "x".repeat(201));
        await f.title(1, 7);
        expect(titles["tab-b"]).toBeUndefined();
    } finally {
        await f.cleanup();
    }
});
