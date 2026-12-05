import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { canDropInLocation, DragProvider, draggedContainer, useDrag, type DragPayload } from "../../clients/ui/src/workbench/drag.tsx";

test("@core drag provider manages publication, cleanup, and transfer formats", async () => {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, Event: window.Event, MutationObserver: window.MutationObserver,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const { createRoot } = await import("react-dom/client");
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);
    let api: ReturnType<typeof useDrag>;
    function Observe() { api = useDrag(); return <div id="state">{api.payload?.id}:{api.hover}</div>; }
    const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
    const source = window.document.createElement("div");
    const other = window.document.createElement("div");
    window.document.body.append(source, other);
    const begin = (payload: DragPayload, element = source) => {
        const data = new Map<string, string>([["text/plain", "previous"]]);
        const dataTransfer = {
            setData: (key: string, value: string) => data.set(key, value),
            clearData: (key: string) => data.delete(key),
            effectAllowed: "",
        };
        api.start(payload, { currentTarget: element, dataTransfer } as never);
        return data;
    };
    try {
        await act(async () => root.render(<DragProvider><Observe /></DragProvider>));
        for (const payload of [{ kind: "item", type: "pane.tab", id: "center" }, { kind: "item", type: "arc.task", id: "tab" }] as const) {
            let data: Map<string, string>;
            await act(async () => { data = begin(payload); await tick(); });
            expect(JSON.parse(data!.get("application/x-vera-layout")!)).toEqual(payload);
            expect(data!.has("text/plain")).toBe(false);
            expect(api!.payload).toEqual(payload);
        }
        for (const payload of [{ kind: "view", id: "view" }, { kind: "container", id: "container" }] as const) {
            let data: Map<string, string>;
            await act(async () => { data = begin(payload); await tick(); });
            expect(data!.get("text/plain")).toBe(payload.id);
            expect(JSON.parse(data!.get("application/x-vera-layout")!)).toEqual(payload);
            expect(api!.payload).toEqual(payload);
        }
        expect(canDropInLocation({ kind: "item", type: "pane.tab", id: "x" }, "rightPane")).toBe(false);
        expect(draggedContainer({ kind: "item", type: "pane.tab", id: "x" })).toBeUndefined();
        expect(draggedContainer({ kind: "item", type: "arc.task", id: "x" })).toBeUndefined();
        expect(canDropInLocation({ kind: "view", id: "view" }, "rightPane")).toBe(true);

        await act(async () => {
            window.dispatchEvent(new window.Event("drop"));
            begin({ kind: "item", type: "pane.tab", id: "new" }, other);
            await tick();
        });
        expect(api!.payload?.id).toBe("new");
        await act(async () => { source.dispatchEvent(new window.Event("dragend", { bubbles: true })); await tick(); });
        expect(api!.payload?.id).toBe("new");
        await act(async () => { api!.setHover("target"); window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })); await tick(); });
        expect(api!.payload).toBeUndefined();
        expect(api!.hover).toBeUndefined();
        await act(async () => { begin({ kind: "item", type: "pane.tab", id: "pending" }); window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })); await tick(); });
        expect(api!.payload).toBeUndefined();
        await act(async () => { begin({ kind: "item", type: "pane.tab", id: "removed" }, other); await tick(); });
        expect(api!.payload?.id).toBe("removed");
        await act(async () => { other.remove(); await tick(); });
        expect(api!.payload).toBeUndefined();
        await act(async () => { begin({ kind: "item", type: "pane.tab", id: "drop" }); await tick(); });
        await act(async () => { window.dispatchEvent(new window.Event("drop")); await tick(); });
        expect(api!.payload).toBeUndefined();
        await act(async () => { begin({ kind: "item", type: "pane.tab", id: "end" }); await tick(); });
        await act(async () => { source.dispatchEvent(new window.Event("dragend", { bubbles: true })); await tick(); });
        expect(api!.payload).toBeUndefined();
        await act(async () => { begin({ kind: "item", type: "pane.tab", id: "dismiss" }); await tick(); });
        await act(async () => { window.dispatchEvent(new window.Event("pagehide")); });
        expect(api!.payload).toBeUndefined();
        await act(async () => { begin({ kind: "item", type: "pane.tab", id: "unmount" }); root.unmount(); await tick(); });
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
