import { expect, test } from "bun:test";

import { createSignInSlot } from "../../clients/desktop/src/mcp-sign-in-slot.ts";

test("a second sign-in is refused while one is open", () => {
    const slot = createSignInSlot();
    const first = slot.open();
    expect(first).toBeDefined();
    expect(slot.open()).toBeUndefined();
});

test("cancel aborts the open sign-in, the only one", () => {
    const slot = createSignInSlot();
    const first = slot.open();
    slot.cancel();
    expect(first?.signal.aborted).toBe(true);
});

test("a sign-in can open again after the first one closes", () => {
    const slot = createSignInSlot();
    const first = slot.open();
    if (first === undefined) throw new Error("the first sign-in should open");
    slot.close(first);
    expect(slot.open()).toBeDefined();
});

test("closing a sign-in that is not the open one leaves the open one in place", () => {
    const slot = createSignInSlot();
    const open = slot.open();
    slot.close(new AbortController());
    expect(slot.open()).toBeUndefined();
    slot.cancel();
    expect(open?.signal.aborted).toBe(true);
});
