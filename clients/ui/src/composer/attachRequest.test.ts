import { expect, test } from "bun:test";

import { COMPOSER_ATTACH_EVENT, requestComposerAttach, type ComposerAttachRequest } from "./attachRequest.ts";

test("the title bar hands picked paths to the composer for one session", () => {
    const target = new EventTarget();
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { value: target, configurable: true });
    try {
        let seen: ComposerAttachRequest | undefined;
        target.addEventListener(COMPOSER_ATTACH_EVENT, (event) => {
            seen = (event as CustomEvent<ComposerAttachRequest>).detail;
        });
        requestComposerAttach("agent-one", ["/tmp/crow.png"]);
        expect(seen).toEqual({ agentId: "agent-one", paths: ["/tmp/crow.png"] });
        requestComposerAttach("agent-one", []);
        expect(seen).toEqual({ agentId: "agent-one", paths: ["/tmp/crow.png"] });
    } finally {
        if (original === undefined) delete (globalThis as { window?: unknown }).window;
        else Object.defineProperty(globalThis, "window", original);
    }
});
