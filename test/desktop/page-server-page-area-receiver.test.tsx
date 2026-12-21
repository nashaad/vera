import { expect, test } from "bun:test";
import { act, useRef, useState } from "react";

import { installDOM } from "../dom.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions, registerPaneKind } from "../../clients/ui/src/registry/core.ts";
import { PageServerFrame } from "../../clients/ui/src/views/PageServerFrame.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction } from "../../clients/ui/src/workbench/state.ts";

const sourcePath = "/x/vera.source/source";
const pagePath = "/x/vera.crow/board";
const pageServer = { ok: true as const, url: "http://127.0.0.1:8090/", pages: [
    { path: sourcePath, label: "Source", extensionId: "vera.source", pageId: "source" },
    { path: pagePath, label: "Board", extensionId: "vera.crow", pageId: "board", pane: true, preferredArea: "rightPane" as const },
] };

test("@core authenticated iframe area reaches routing and malformed requests are refused", async () => {
    const restore = installDOM();
    const previous = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    let frameGeneration = 1;
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        verifyPageServerFrame: async () => ({ identity: "source", generation: frameGeneration, documentGeneration: 1 }),
    } });
    const registry = new ContributionRegistry();
    registerCoreContributions(registry);
    for (const kind of pageKinds(pageServer.pages)) registerPaneKind(registry, kind);
    const snapshot = registry.snapshot();
    const commands = new CommandRegistry();
    const container = document.createElement("div");
    document.body.append(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container);
    let current = initialWorkbenchState(defaultLayout(), undefined, snapshot);
    function Harness() {
        const [state, setState] = useState(current);
        const ref = useRef(state);
        ref.current = state;
        const propose = (action: WorkbenchAction) => reduceWorkbench(ref.current, action, snapshot);
        const dispatch = (action: WorkbenchAction) => { current = propose(action); ref.current = current; setState(current); };
        const api = { layout: resolveLayout(state.layout, snapshot), dispatch: (action: Parameters<WorkbenchApi["dispatch"]>[0]) => dispatch({ type: "layout", action }) } as WorkbenchApi;
        return <WorkbenchContext.Provider value={api}>
            <RouterProvider commands={commands} loaded workbench={state} restoredSessionId={undefined}
                dispatchWorkbench={dispatch} getWorkbench={() => ref.current} proposeWorkbench={propose}>
                <PageServerFrame pageServer={pageServer} entry={sourcePath} title="Source" path={sourcePath} visible eligible round={0} />
            </RouterProvider>
        </WorkbenchContext.Provider>;
    }
    try {
        await act(async () => root.render(<Harness />));
        const frame = container.querySelector("iframe")!;
        const source = frame.contentWindow!;
        const posts: Array<Record<string, unknown>> = [];
        source.postMessage = (message: unknown) => { if (typeof message === "object" && message !== null) posts.push(message as Record<string, unknown>); };
        const send = (message: object, origin = "http://127.0.0.1:8090") => window.dispatchEvent(new window.MessageEvent("message", {
            source, origin, data: { channel: "vera-pane-context-v1", ...message },
        }));
        await act(async () => { send({ kind: "available" }); await Promise.resolve(); await Promise.resolve(); });
        const token = posts.findLast((post) => post.kind === "hello")?.token;
        expect(typeof token).toBe("string");
        await act(async () => {
            send({ kind: "open", token, id: "good", extensionId: "vera.crow", pageId: "board", query: { item: "one" }, preferredArea: "center" });
            await Promise.resolve(); await Promise.resolve();
        });
        expect(posts).toContainEqual(expect.objectContaining({ kind: "open-result", id: "good", opened: true }));
        const tab = current.layout.panes.center.tabs.find((candidate) => candidate.container === `page:${pagePath}`)!;
        expect(tab.container).toBe(`page:${pagePath}`);
        expect(pageTabs.get(tab.id)).toBe(`${pagePath}?item=one`);
        await act(async () => {
            send({ kind: "open", token, id: "bad", extensionId: "vera.crow", pageId: "board", preferredArea: "left" });
            send({ kind: "open", token: "forged", id: "forged", extensionId: "vera.crow", pageId: "board", preferredArea: "rightPane" });
            send({ kind: "open", token, id: "wrong-origin", extensionId: "vera.crow", pageId: "board" }, "http://127.0.0.1:8091");
            await Promise.resolve(); await Promise.resolve();
        });
        expect(posts).toContainEqual(expect.objectContaining({ kind: "open-result", id: "bad", opened: false }));
        expect(posts.some((post) => post.id === "forged" || post.id === "wrong-origin")).toBe(false);
        frameGeneration = 2;
        await act(async () => {
            send({ kind: "open", token, id: "stale", extensionId: "vera.crow", pageId: "board", preferredArea: "rightPane" });
            await Promise.resolve(); await Promise.resolve();
        });
        expect(posts.some((post) => post.id === "stale")).toBe(false);
        expect(current.layout.panes.center.tabs.filter((candidate) => candidate.container === `page:${pagePath}`)).toHaveLength(1);
        expect(current.layout.panes.rightPane.tabs).toHaveLength(0);
    } finally {
        await act(async () => root.unmount());
        pageTabs.reset();
        container.remove();
        restore();
        if (previous === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
        else Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
    }
});
