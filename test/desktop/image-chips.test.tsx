import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { ImageChips, type ImageChip } from "../../clients/ui/src/composer/ImageChips.tsx";
import { droppedImage, rememberDroppedImage } from "../../clients/ui/src/images/droppedFiles.ts";
import { ImagesContext, type Images, type ShownImage } from "../../clients/ui/src/images/ImagesContext.tsx";

const chip = (path?: string): ImageChip => ({
    key: "parrot", label: "Image 1", name: "parrot.png", attaching: false, image: { path },
});

test("@core a removed or sent chip lets go of its file", async () => {
    const window = new Window();
    const globals: Record<string, unknown> = {
        window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true,
        IntersectionObserver: class { observe() {} disconnect() {} },
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    try {
        const { createRoot } = await import("react-dom/client");
        let pending: readonly ShownImage[] = [];
        const images: Images = { store: undefined, open: () => {}, holdPending: (held) => { pending = held; return () => {}; } };
        const root = createRoot(window.document.body.appendChild(window.document.createElement("div")) as unknown as Element);
        const show = (chips: readonly ImageChip[]) => act(async () => root.render(
            <ImagesContext.Provider value={images}><ImageChips chips={chips} onRemove={() => {}} /></ImagesContext.Provider>,
        ));

        rememberDroppedImage("/treasure/parrot.png", new File(["squawk"], "parrot.png", { type: "image/png" }));
        await show([chip("/treasure/parrot.png")]);
        // The path leaves the chip once the host has the image; the file stays with it.
        await show([chip()]);
        expect(pending.map((image) => image.source.kind)).toEqual(["file"]);

        await show([]);
        expect(droppedImage("/treasure/parrot.png")).toBeUndefined();
        await show([chip()]);
        expect(pending).toEqual([]);
        await act(async () => root.unmount());
    } finally {
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, descriptor);
        }
        await window.happyDOM.close();
    }
});
