import { expect, test } from "bun:test";
import { TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { createTuiRightPaneTabs } from "../../clients/tui/right-pane-tabs.ts";
import { FALLBACK_TUI_THEME } from "../../clients/tui/theme.ts";

test("tab strip renders selection, close controls and a pinned plus", async () => {
    const setup = await createTestRenderer({ width: 30, height: 2 });
    const selected: string[] = [];
    const closed: string[] = [];
    let added = 0;
    const view = createTuiRightPaneTabs({ renderer: setup.renderer, theme: FALLBACK_TUI_THEME, onSelect: (id) => selected.push(id), onClose: (id) => closed.push(id), onAdd: () => added++ });
    setup.renderer.root.add(view.box);
    try {
        view.update([{ id: "a", title: "Crow" }, { id: "b", title: "Ship" }], "a", 30);
        await setup.flush();
        const frame = setup.captureCharFrame().split("\n")[0]!;
        expect(frame).toContain(" Crow      ×  Ship      ×");
        expect(frame[29]).toBe("+");
        await setup.mockMouse.click(frame.indexOf("Ship"), 0);
        await setup.mockMouse.click(frame.indexOf("×"), 0);
        await setup.mockMouse.click(29, 0);
        expect(selected).toEqual(["b"]);
        expect(closed).toEqual(["a"]);
        expect(added).toBe(1);
    } finally { setup.renderer.destroy(); }
});

test("selection releases and drags do not activate strip controls", async () => {
    const setup = await createTestRenderer({ width: 24, height: 2 });
    const actions: string[] = [];
    const view = createTuiRightPaneTabs({ renderer: setup.renderer, theme: FALLBACK_TUI_THEME, onSelect: () => actions.push("select"), onClose: () => actions.push("close"), onAdd: () => actions.push("add") });
    setup.renderer.root.add(view.box);
    setup.renderer.root.add(new TextRenderable(setup.renderer, { content: "selectable transcript", height: 1, selectable: true }));
    try {
        view.update([{ id: "a", title: "Crow" }], "a", 24);
        await setup.flush();
        const frame = setup.captureCharFrame().split("\n")[0]!;
        for (const x of [2, frame.indexOf("×"), 23]) {
            await setup.mockMouse.pressDown(2, 1);
            await setup.mockMouse.release(x, 0);
        }
        expect(actions).toEqual([]);
    } finally { setup.renderer.destroy(); }
});

test("overflow keeps nodes bounded and can reach hidden tabs", async () => {
    const setup = await createTestRenderer({ width: 16, height: 1 });
    const view = createTuiRightPaneTabs({ renderer: setup.renderer, theme: FALLBACK_TUI_THEME, onSelect: () => {}, onClose: () => {}, onAdd: () => {} });
    setup.renderer.root.add(view.box);
    try {
        const tabs = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), title: `Crow ${i}` }));
        view.update(tabs, "0", 16);
        await setup.flush();
        expect(view.box.getChildren().length).toBeLessThanOrEqual(16);
        expect(setup.captureCharFrame()).toContain("Crow");
        const first = setup.captureCharFrame();
        const next = first.indexOf("›");
        await setup.mockMouse.click(next, 0);
        await setup.flush();
        expect(setup.captureCharFrame()).not.toBe(first);
        view.update(tabs, "999", 16);
        await setup.flush();
        expect(setup.captureCharFrame()).toContain("Crow 999");
        expect(setup.captureCharFrame()[15]).toBe("+");
    } finally { setup.renderer.destroy(); }
});
