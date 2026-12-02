import { expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { TuiRightPaneComposers } from "../../clients/tui/right-pane-composers.ts";
import { MAX_RIGHT_PANE_TABS, TuiRightPaneState } from "../../clients/tui/right-pane-state.ts";

test("live owners isolate editor state and do not take focus", async () => {
    const setup = await createTestRenderer({ width: 80, height: 20 });
    const tabs = new TuiRightPaneState();
    const registry = new TuiRightPaneComposers(setup.renderer, () => ({ images: [] as string[] }), () => {});
    try {
        const a = registry.open(tabs.openChat("a", "a"));
        const b = registry.open(tabs.openChat("b", "b"));
        setup.renderer.root.add(a.composer);
        setup.renderer.root.add(b.composer);
        a.composer.focus();
        a.composer.setComposerText("crow ");
        a.composer.attachImageChip("a-image");
        a.composer.cursorOffset = 2;
        a.composer.loadSubmittedTexts(["a history"]);
        a.state.images.push("a-image");
        b.composer.setComposerText("other");
        b.composer.attachImageChip("b-image");
        b.composer.loadSubmittedTexts(["b history"]);
        expect(setup.renderer.currentFocusedEditor).toBe(a.composer);
        expect(a.composer.cursorOffset).toBe(2);
        expect(a.composer.imageChipRequestIds()).toEqual(["a-image"]);
        expect(b.composer.imageChipRequestIds()).toEqual(["b-image"]);
        expect(b.state.images).toEqual([]);
        expect(a.composer.id).not.toBe(b.composer.id);
        a.composer.setComposerText("");
        setup.mockInput.pressArrow("up");
        expect(a.composer.plainText).toBe("a history");
        expect(b.composer.plainText).toContain("other");
    } finally {
        registry.dispose();
        setup.renderer.destroy();
    }
});

test("deferred work stays with its origin and cannot mutate a reopened chat", async () => {
    const setup = await createTestRenderer({ width: 80, height: 20 });
    const tabs = new TuiRightPaneState();
    const registry = new TuiRightPaneComposers(setup.renderer, () => ({ images: [] as string[] }), () => {});
    try {
        const chat = tabs.openChat("a", "a");
        const a = registry.open(chat);
        const b = registry.open(tabs.openChat("b", "b"));
        await Promise.resolve().then(() => a.apply((owner) => {
            owner.state.images.push("first");
            owner.composer.insertComposerText("first");
        }));
        expect(a.state.images).toEqual(["first"]);
        expect(a.composer.plainText).toBe("first");
        expect(b.composer.plainText).toBe("");
        let resolve!: () => void;
        const deferred = new Promise<void>((done) => { resolve = done; });
        const operation = deferred.then(() => a.apply((owner) => {
            owner.state.images.push("image");
            owner.composer.insertComposerText("result");
        }));
        expect(registry.close(chat)).toBe(true);
        expect(a.signal.aborted).toBe(true);
        tabs.remove(chat.id);
        const replacement = registry.open(tabs.openChat("a", "a again"));
        resolve();
        expect(await operation).toBe(false);
        expect(replacement.composer.plainText).toBe("");
        expect(b.state.images).toEqual([]);
        expect(registry.get(chat)).toBeUndefined();
        expect(registry.close(chat)).toBe(false);
    } finally {
        registry.dispose();
        setup.renderer.destroy();
    }
});

test("registry bounds owners and disposal is idempotent", async () => {
    const setup = await createTestRenderer({ width: 80, height: 20 });
    const tabs = new TuiRightPaneState();
    const registry = new TuiRightPaneComposers(setup.renderer, () => ({}), () => {});
    try {
        const chats = Array.from({ length: MAX_RIGHT_PANE_TABS }, (_, i) => tabs.openChat(String(i), String(i)));
        const owners = chats.map((chat) => registry.open(chat));
        expect(registry.open(chats[0]!)).toBe(owners[0]!);
        expect(() => registry.open({ ...chats[0]!, id: "extra" })).toThrow();
        registry.dispose();
        registry.dispose();
        expect(owners.every((owner) => owner.signal.aborted)).toBe(true);
        expect(() => registry.open(chats[0]!)).toThrow();
    } finally {
        registry.dispose();
        setup.renderer.destroy();
    }
});
