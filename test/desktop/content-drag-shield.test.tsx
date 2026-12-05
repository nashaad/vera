import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { ComposerBox } from "../../clients/ui/src/composer/ComposerBox.tsx";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { DragProvider, useDrag, type DragPayload } from "../../clients/ui/src/workbench/drag.tsx";
import { LiveContent } from "../../clients/ui/src/workbench/LiveContent.tsx";

test("@core content shields follow opposite-body geometry and drag cleanup", async () => {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, Event: window.Event,
        ResizeObserver: window.ResizeObserver, MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        loadLayout: async () => undefined, saveLayout: async () => {}, onEvent: () => () => {},
    } });
    const rootNode = window.document.createElement("div");
    const center = window.document.createElement("main");
    const right = window.document.createElement("div");
    const source = window.document.createElement("button");
    window.document.body.append(rootNode, center, right, source);
    const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });
    Object.defineProperty(rootNode, "getBoundingClientRect", { configurable: true, value: () => rect(10, 20, 1000, 700) });
    Object.defineProperty(center, "getBoundingClientRect", { configurable: true, value: () => rect(30, 70, 600, 500) });
    Object.defineProperty(right, "getBoundingClientRect", { configurable: true, value: () => rect(650, 70, 300, 500) });
    const kinds = pageKinds([]);
    const hidden = new Set<string>();
    const environment = { connection: { phase: "disconnected", sessionRows: [] }, refreshSessions: () => {} } as unknown as ViewEnvironment;
    let controller!: LayoutController;
    let start: (payload: DragPayload, event: unknown) => void = () => {};
    let payload: DragPayload | undefined;
    let dropped: readonly File[] = [];
    function Contents() {
        const drag = useDrag();
        start = drag.start as typeof start;
        payload = drag.payload;
        return <>
            <LiveContent root={rootNode as unknown as HTMLElement} center={center as unknown as HTMLElement}
                rightPane={right as unknown as HTMLElement} rightVisible platform="darwin" />
            <div data-test-composer><ComposerBox text="" onText={() => {}} placeholder="" disabled={false} onKeyDown={() => {}}
                buttonMode="send" buttonEnabled={false} onPress={() => {}} attachEnabled autoFocus={false}
                onFiles={(files) => { dropped = files; }} /></div>
        </>;
    }
    function Fixture() {
        controller = useLayout(hidden, kinds);
        const workbench: WorkbenchApi = { layout: controller.layout, dispatch: controller.dispatch, run: controller.run, hidden, openMenu: () => {} };
        return <WorkbenchContext.Provider value={workbench}>
            <RouterProvider commands={controller.commands} loaded={controller.loaded}
                workbench={controller.workbench} restoredSessionId={controller.restoredSessionId}
                dispatchWorkbench={controller.dispatchWorkbench} getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
                <ViewEnvContext.Provider value={environment}><DragProvider><Contents /></DragProvider></ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchContext.Provider>;
    }
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(rootNode as unknown as HTMLElement);
    const begin = async (payload: DragPayload) => {
        await act(async () => {
            start(payload, { currentTarget: source, dataTransfer: { setData() {}, clearData() {}, effectAllowed: "none" } });
            await new Promise((resolve) => setTimeout(resolve, 5));
        });
    };
    try {
        await act(async () => { root.render(<Fixture />); await Promise.resolve(); await Promise.resolve(); });
        await begin({ kind: "item", type: "pane.tab", id: "missing" });
        const shieldNode = rootNode.querySelector('[data-content-shield="center"]')!;
        const shield = shieldNode as unknown as HTMLElement;
        expect(shieldNode).not.toBeNull();
        expect(shield.style.left).toBe("20px");
        expect(shield.style.top).toBe("50px");
        expect(shield.style.width).toBe("600px");
        expect(shield.style.height).toBe("500px");
        expect(shield.hasAttribute("data-drop")).toBe(false);
        expect(rootNode.querySelector('[data-content-shield="rightPane"]')).toBeNull();
        await act(async () => {
            shieldNode.dispatchEvent(new window.PointerEvent("pointermove", { bubbles: true, buttons: 1 }));
            await new Promise((resolve) => setTimeout(resolve, 5));
        });
        expect(rootNode.querySelector('[data-content-shield="center"]')).toBe(shieldNode);
        expect(payload?.id).toBe("missing");
        await act(async () => {
            shieldNode.dispatchEvent(new window.PointerEvent("pointermove", { bubbles: true, buttons: 0 }));
            await new Promise((resolve) => setTimeout(resolve, 5));
        });
        expect(rootNode.querySelector("[data-content-shield]")).toBeNull();
        expect(payload).toBeUndefined();
        await begin({ kind: "item", type: "pane.tab", id: "old" });
        const oldShield = rootNode.querySelector('[data-content-shield="center"]')!;
        await act(async () => {
            oldShield.dispatchEvent(new window.PointerEvent("pointermove", { bubbles: true, buttons: 0 }));
            start({ kind: "item", type: "pane.tab", id: "new" },
                { currentTarget: source, dataTransfer: { setData() {}, clearData() {}, effectAllowed: "none" } });
            await new Promise((resolve) => setTimeout(resolve, 5));
        });
        expect(payload?.id).toBe("new");
        expect(rootNode.querySelector('[data-content-shield="center"]')).not.toBeNull();
        await act(async () => {
            rootNode.querySelector('[data-content-shield="center"]')!.dispatchEvent(
                new window.PointerEvent("pointerdown", { bubbles: true, buttons: 1 }),
            );
            await new Promise((resolve) => setTimeout(resolve, 5));
        });
        expect(rootNode.querySelector("[data-content-shield]")).toBeNull();
        expect(payload).toBeUndefined();
        await begin({ kind: "item", type: "pane.tab", id: "mouse" });
        await act(async () => {
            rootNode.querySelector('[data-content-shield="center"]')!.dispatchEvent(
                new window.MouseEvent("mousemove", { bubbles: true, buttons: 1 }),
            );
            await new Promise((resolve) => setTimeout(resolve, 5));
        });
        expect(payload?.id).toBe("mouse");
        await act(async () => {
            rootNode.querySelector('[data-content-shield="center"]')!.dispatchEvent(
                new window.MouseEvent("mousemove", { bubbles: true, buttons: 0 }),
            );
            await new Promise((resolve) => setTimeout(resolve, 5));
        });
        expect(rootNode.querySelector("[data-content-shield]")).toBeNull();
        expect(payload).toBeUndefined();
        const composer = rootNode.querySelector("[data-test-composer] .composer")!;
        const send = async (type: string, transfer: unknown): Promise<boolean> => {
            const event = new window.Event(type, { bubbles: true, cancelable: true });
            Object.defineProperty(event, "dataTransfer", { value: transfer });
            let accepted = true;
            await act(async () => { accepted = composer.dispatchEvent(event); });
            return accepted;
        };
        const image = new window.File(["image"], "crow.png", { type: "image/png" });
        const files = { types: ["Files"], files: [image] };
        expect(await send("dragover", files)).toBe(false);
        expect(composer.getAttribute("data-dropping")).toBe("true");
        expect(await send("drop", files)).toBe(false);
        expect(dropped).toEqual([image as unknown as File]);
        expect(rootNode.querySelector("[data-content-shield]")).toBeNull();
        const text = { types: ["text/plain"], files: [] };
        expect(await send("dragover", text)).toBe(true);
        expect(await send("drop", text)).toBe(true);
        expect(dropped).toEqual([image as unknown as File]);
        expect(rootNode.querySelector("[data-content-shield]")).toBeNull();
        await begin({ kind: "view", id: "core.chat" });
        expect(rootNode.querySelector("[data-content-shield]")).toBeNull();
        await begin({ kind: "container", id: "core.browser" });
        expect(rootNode.querySelector("[data-content-shield]")).toBeNull();
        Object.defineProperty(center, "getBoundingClientRect", { configurable: true, value: () => rect(30, 70, 0, 0) });
        await act(async () => window.dispatchEvent(new window.Event("resize")));
        await begin({ kind: "item", type: "pane.tab", id: "missing" });
        expect(rootNode.querySelector("[data-content-shield]")).toBeNull();
        await act(async () => {
            controller.dispatch({ type: "toggleLocation", location: "rightPane" });
            controller.dispatch({ type: "openTab", container: "core.browser", tab: "browser" });
        });
        expect(controller.layout.panes.rightPane.activeTab?.container.id).toBe("core.browser");
        await begin({ kind: "item", type: "pane.tab", id: "missing" });
        expect(rootNode.querySelector('[data-content-shield="rightPane"]')).toBeNull();
        await act(async () => controller.dispatch({ type: "openTab", container: "core.chat", tab: "chat" }));
        expect(controller.layout.panes.rightPane.activeTab?.container.id).toBe("core.chat");
        const rightShield = rootNode.querySelector('[data-content-shield="rightPane"]') as unknown as HTMLElement;
        expect(rightShield).not.toBeNull();
        expect(rightShield.style.left).toBe("640px");
        expect(rightShield.style.top).toBe("50px");
        expect(rightShield.style.width).toBe("300px");
        expect(rightShield.hasAttribute("data-drop")).toBe(false);
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
