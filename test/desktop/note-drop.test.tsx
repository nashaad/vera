import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { ComposerBox } from "../../clients/ui/src/composer/ComposerBox.tsx";
import { TranscriptDrop } from "../../clients/ui/src/session/TranscriptDrop.tsx";
import { DragProvider, useDrag, type DragPayload } from "../../clients/ui/src/workbench/drag.tsx";

const note: DragPayload = { kind: "item", type: "notes.note", id: "crow/plan" };

test("@core a note dropped on the chat is referenced there and never reaches a pane", async () => {
    const window = new Window({ url: "https://example.test/" });
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
        CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent, IS_REACT_ACT_ENVIRONMENT: true,
        ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
        MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    };
    for (const [key, value] of Object.entries(globals)) {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const transfer = () => ({
        types: ["application/x-vera-layout"],
        items: [],
        files: [],
        data: new Map<string, string>(),
        effectAllowed: "none",
        dropEffect: "none",
        setData(key: string, value: string) { this.data.set(key, value); },
        clearData(key: string) { this.data.delete(key); },
        getData(key: string) { return this.data.get(key) ?? ""; },
    });
    const notes: string[] = [];
    const pane: string[] = [];
    const inserts: unknown[] = [];
    window.addEventListener("vera-composer-note", (event) => inserts.push((event as unknown as CustomEvent).detail));
    let start: (payload: DragPayload) => Promise<void> = async () => {};
    function Probe() {
        const drag = useDrag();
        start = async (payload) => {
            await act(async () => {
                drag.start(payload, { currentTarget: container.querySelector("#source"), dataTransfer: transfer() } as never);
                await new Promise((resolve) => setTimeout(resolve, 5));
            });
        };
        return null;
    }
    const send = async (target: Element, type: string, data: unknown = transfer()) => {
        const event = new window.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: data });
        Object.defineProperty(event, "relatedTarget", { value: null });
        let accepted = true;
        await act(async () => { accepted = target.dispatchEvent(event); });
        return accepted;
    };
    const render = async (composerEnabled: boolean) => {
        await act(async () => root.render(
            <DragProvider>
                <Probe />
                <div id="source" />
                <div onDrop={() => pane.push("drop")} onDragOver={() => pane.push("over")}>
                    <TranscriptDrop agentId="crow" enabled>
                        <div className="transcript-scroll"><span id="transcript" /></div>
                    </TranscriptDrop>
                    <ComposerBox
                        text="see"
                        onText={() => {}}
                        placeholder=""
                        disabled={!composerEnabled}
                        onKeyDown={() => {}}
                        buttonMode="send"
                        buttonEnabled={false}
                        onPress={() => {}}
                        onNote={(id) => notes.push(id)}
                        attachEnabled
                        autoFocus={false}
                    />
                </div>
            </DragProvider>,
        ));
    };
    try {
        await render(true);
        await start(note);
        const transcript = container.querySelector("#transcript")!;
        const composer = container.querySelector(".composer")!;
        const overlay = () => container.querySelector(".transcript-drop-overlay");

        expect(await send(transcript, "dragover")).toBe(false);
        expect(overlay()?.getAttribute("data-active")).toBe("true");
        expect(overlay()?.textContent).toBe("Drop note to reference");

        expect(await send(transcript, "drop")).toBe(false);
        expect(inserts).toEqual([{ agentId: "crow", id: "crow/plan" }]);
        expect(overlay()?.getAttribute("data-active")).toBe("false");

        await start(note);
        expect(await send(composer, "dragover")).toBe(false);
        expect(composer.getAttribute("data-dropping")).toBe("true");
        expect(await send(composer, "drop")).toBe(false);
        expect(notes).toEqual(["crow/plan"]);
        expect(composer.getAttribute("data-dropping")).toBe("false");

        expect(pane).toEqual([]);

        await render(false);
        await start(note);
        expect(await send(composer, "dragover")).toBe(false);
        expect(composer.getAttribute("data-dropping")).toBe("false");
        expect(await send(composer, "drop")).toBe(false);
        expect(notes).toEqual(["crow/plan"]);
        expect(pane).toEqual([]);
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
