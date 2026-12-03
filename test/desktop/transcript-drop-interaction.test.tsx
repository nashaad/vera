import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { TranscriptDrop } from "../../clients/ui/src/session/TranscriptDrop.tsx";

test("@core transcript drop recovers when a hovered node is replaced", async () => {
    const window = new Window();
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
        CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const image = new window.File(["image"], "crow.png", { type: "image/png" });
    const transfer = { types: ["Files"], items: [{ kind: "file", type: "image/png" }], files: [image] };
    const drops: unknown[] = [];
    window.addEventListener("vera-composer-drop", (event) => drops.push((event as unknown as CustomEvent).detail));
    const send = async (target: Element, type: string, data: unknown = transfer, related: Element | null = null) => {
        const event = new window.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: data });
        Object.defineProperty(event, "relatedTarget", { value: related });
        let accepted = true;
        await act(async () => { accepted = target.dispatchEvent(event); });
        return accepted;
    };
    const active = () => container.querySelector(".transcript-drop-overlay")?.getAttribute("data-active");
    const render = async (enabled: boolean, agentId = "crow") => {
        await act(async () => root.render(<TranscriptDrop agentId={agentId} enabled={enabled}><div className="transcript-scroll"><span id="hovered" /></div></TranscriptDrop>));
    };
    try {
        await render(true);
        const wrapper = container.querySelector(".transcript-drop")!;
        const scroll = container.querySelector(".transcript-scroll")!;
        const hovered = container.querySelector("#hovered")!;
        await send(hovered, "dragenter");
        expect(active()).toBe("true");
        await send(hovered, "dragleave", transfer, scroll);
        expect(active()).toBe("true");
        hovered.remove();
        await send(wrapper, "dragleave");
        expect(active()).toBe("false");
        expect(await send(scroll, "dragover")).toBe(false);
        expect(active()).toBe("true");
        await send(window.document.body, "dragover");
        expect(active()).toBe("false");
        await send(scroll, "dragenter");
        await act(async () => { window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })); });
        expect(active()).toBe("false");
        await send(scroll, "dragenter");
        await act(async () => { window.dispatchEvent(new window.Event("dragend")); });
        expect(active()).toBe("false");
        await send(scroll, "dragenter");
        expect(await send(scroll, "drop")).toBe(false);
        expect(active()).toBe("false");
        expect(drops).toEqual([{ agentId: "crow", files: [image] }]);
        const text = { types: ["text/plain"], items: [{ kind: "string", type: "text/plain" }], files: [] };
        await send(scroll, "dragenter", text);
        expect(active()).toBe("false");
        expect(await send(scroll, "dragover", text)).toBe(true);
        await render(false);
        await send(scroll, "dragenter");
        expect(active()).toBe("false");
        await send(scroll, "drop");
        expect(drops).toHaveLength(1);
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
