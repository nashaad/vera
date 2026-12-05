import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { composerDraft, discardComposerDraft } from "../../clients/ui/src/composer/draft-state.ts";
import { useFiles } from "../../clients/ui/src/composer/useFiles.ts";
import { useSessionImages, type SessionImages } from "../../clients/ui/src/composer/useImages.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { ImageReply } from "../../clients/ui/src/session/model.ts";

async function withDom(run: (container: HTMLElement, createRoot: typeof import("react-dom/client")["createRoot"]) => Promise<void>): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = { window, document: window.document, navigator: window.navigator, Node: window.Node, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    try {
        const { createRoot } = await import("react-dom/client");
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        await run(container as unknown as HTMLElement, createRoot);
    } finally {
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, descriptor);
        }
    }
}

test("@core a pending image retries on remount and an attached image does not", async () => {
    await withDom(async (container, createRoot) => {
        const draft = composerDraft("image.mount", "agent");
        const sent: Array<{ type: string; requestId: string; path: string }> = [];
        const send = (line: string) => sent.push(JSON.parse(line));
        const refused = () => {};
        let controls: SessionImages;
        let attached = true;
        let replies: readonly ImageReply[] = [];
        let root: Root | undefined;
        function Fixture() { controls = useSessionImages(send, replies, refused, draft, attached); return null; }
        const mount = async () => { root = createRoot(container); await act(async () => { root!.render(<Fixture />); }); };
        const render = async () => { await act(async () => { root!.render(<Fixture />); }); };
        const unmount = async () => { await act(async () => { root!.unmount(); }); root = undefined; };
        try {
            await mount();
            await act(async () => { controls.add(["/synthetic/a.png"]); });
            expect(sent).toHaveLength(1);
            expect(sent[0]?.path).toBe("/synthetic/a.png");
            const requestId = sent[0]!.requestId;
            await unmount();
            attached = false;
            await mount();
            expect(controls!.images).toHaveLength(1);
            expect(sent).toHaveLength(1);
            attached = true;
            await render();
            expect(sent).toHaveLength(2);
            expect(sent[1]?.requestId).toBe(requestId);
            replies = [{ requestId, outcome: "attached", attachmentId: "synthetic-image" }];
            await render();
            expect(controls!.images[0]?.attachmentId).toBe("synthetic-image");
            await unmount();
            replies = [];
            await mount();
            expect(controls!.images[0]?.attachmentId).toBe("synthetic-image");
            expect(sent).toHaveLength(2);
        } finally {
            if (root) await unmount();
            discardComposerDraft("image.mount");
        }
    });
});

test("@core file validation finishing after unmount retains the selected file", async () => {
    await withDom(async (container, createRoot) => {
        const draft = composerDraft("file.mount", "agent");
        let finish: (value: { kind: "file" }) => void = () => {};
        const bridge = { checkComposerFile: () => new Promise((resolve) => { finish = resolve; }) } as unknown as DesktopBridge;
        const addImages = () => {};
        const notice = () => {};
        let controls: ReturnType<typeof useFiles>;
        let root: Root | undefined;
        function Fixture() { controls = useFiles(bridge, "/synthetic", true, 0, addImages, notice, draft); return null; }
        const mount = async () => { root = createRoot(container); await act(async () => { root!.render(<Fixture />); }); };
        const unmount = async () => { await act(async () => { root!.unmount(); }); root = undefined; };
        try {
            await mount();
            let pending!: Promise<void>;
            await act(async () => { pending = controls.add(["/synthetic/a.txt"]); });
            expect(controls!.busy).toBe(true);
            await unmount();
            await act(async () => { finish({ kind: "file" }); await pending; });
            await mount();
            expect(controls!.files).toEqual(["/synthetic/a.txt"]);
            expect(controls!.busy).toBe(false);
        } finally {
            if (root) await unmount();
            discardComposerDraft("file.mount");
        }
    });
});
