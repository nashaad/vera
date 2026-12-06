import { expect, test } from "bun:test";

import { COMPOSER_PICK_EVENT, requestComposerPick, type ComposerPickRequest } from "./attachRequest.ts";

test("the overview asks the composer for one session to open its picker", () => {
    const target = new EventTarget();
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { value: target, configurable: true });
    try {
        let seen: ComposerPickRequest | undefined;
        target.addEventListener(COMPOSER_PICK_EVENT, (event) => {
            seen = (event as CustomEvent<ComposerPickRequest>).detail;
        });
        requestComposerPick("agent-one");
        expect(seen).toEqual({ agentId: "agent-one" });
    } finally {
        if (original === undefined) delete (globalThis as { window?: unknown }).window;
        else Object.defineProperty(globalThis, "window", original);
    }
});
