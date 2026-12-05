import { expect, test } from "bun:test";
import { RGBA, TextAttributes, TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { createTuiRightPaneTabs } from "../../clients/tui/right-pane-tabs.ts";
import { FALLBACK_TUI_THEME } from "../../clients/tui/theme.ts";

test("pane controls render Back and separate add and hide targets", async () => {
    const setup = await createTestRenderer({ width: 40, height: 2 });
    const selected: string[] = [];
    const closed: string[] = [];
    let added = 0;
    let backed = 0;
    let hidden = 0;
    const view = createTuiRightPaneTabs({ renderer: setup.renderer, theme: FALLBACK_TUI_THEME, onSelect: (id) => selected.push(id), onClose: (id) => closed.push(id), onAdd: () => added++, onBack: () => backed++, onHide: () => hidden++ });
    setup.renderer.root.add(view.box);
    try {
        view.update([{ id: "a", title: "Crow" }, { id: "b", title: "Ship" }], "a", 40);
        await setup.flush();
        const frame = setup.captureCharFrame().split("\n")[0]!;
        expect(frame).toContain("← Back");
        expect(frame).toContain("Crow");
        expect(frame).toContain("Ship");
        expect(frame.slice(-8)).toBe(" +  ›   ");
        const add = view.box.findDescendantById("sidebar-tab-add") as TextRenderable;
        const hide = view.box.findDescendantById("sidebar-tab-hide") as TextRenderable;
        expect([add.x, add.width, add.height, hide.x, hide.width]).toEqual([32, 3, 1, 36, 1]);
        expect(add.bg.toInts()).toEqual(RGBA.fromHex("#63a8f8").toInts());
        expect(add.fg.toInts()).toEqual(RGBA.fromHex("#00002e").toInts());
        expect(hide.fg.toInts()).toEqual(RGBA.fromHex("#3283b0").toInts());
        expect(hide.bg.a).toBe(0);
        const plus = setup.captureSpans().lines[0]!.spans.find((span) => span.text.includes("+"))!;
        expect(plus.text).toBe(" + ");
        expect(plus.bg.toInts()).toEqual(RGBA.fromHex("#63a8f8").toInts());
        expect(plus.attributes & TextAttributes.BOLD).toBe(TextAttributes.BOLD);
        const chevron = setup.captureSpans().lines[0]!.spans.find((span) => span.text.includes("›") && span.fg.equals(RGBA.fromHex("#3283b0")));
        expect(chevron).toBeDefined();
        await setup.mockMouse.click(frame.indexOf("Ship"), 0);
        await setup.mockMouse.click(frame.indexOf("×"), 0);
        await setup.mockMouse.click(frame.indexOf("Back"), 0);
        for (let x = add.x; x < add.x + add.width; x++) await setup.mockMouse.click(x, 0);
        await setup.mockMouse.pressDown(add.x, 0);
        await setup.mockMouse.release(add.x + 2, 0);
        await setup.mockMouse.click(add.x + add.width, 0);
        await setup.mockMouse.click(hide.x + 1, 0);
        await setup.mockMouse.click(hide.x, 0);
        expect(selected).toEqual(["b"]);
        expect(closed).toEqual(["a"]);
        expect(added).toBe(4);
        expect(backed).toBe(1);
        expect(hidden).toBe(1);
        view.setTheme({ text: "#abcdef", muted: "#123456" });
        await setup.flush();
        const updatedAdd = view.box.findDescendantById("sidebar-tab-add") as TextRenderable;
        const updatedHide = view.box.findDescendantById("sidebar-tab-hide") as TextRenderable;
        expect(updatedAdd.bg.toInts()).toEqual(RGBA.fromHex("#63a8f8").toInts());
        expect(updatedAdd.fg.toInts()).toEqual(RGBA.fromHex("#00002e").toInts());
        expect(updatedHide.fg.toInts()).toEqual(RGBA.fromHex("#3283b0").toInts());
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
        for (const x of [2, frame.indexOf("×"), frame.indexOf("+"), 23]) {
            await setup.mockMouse.pressDown(2, 1);
            await setup.mockMouse.release(x, 0);
        }
        expect(actions).toEqual([]);
    } finally { setup.renderer.destroy(); }
});

test("overflow keeps nodes bounded and can reach hidden tabs", async () => {
    const setup = await createTestRenderer({ width: 24, height: 1 });
    let added = 0;
    let hidden = 0;
    const view = createTuiRightPaneTabs({ renderer: setup.renderer, theme: FALLBACK_TUI_THEME, onSelect: () => {}, onClose: () => {}, onAdd: () => added++, onHide: () => hidden++ });
    setup.renderer.root.add(view.box);
    try {
        const tabs = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), title: `Crow ${i}` }));
        view.update(tabs, "0", 24);
        await setup.flush();
        expect(view.box.getChildren().length).toBeLessThanOrEqual(16);
        expect(setup.captureCharFrame()).toContain("Crow");
        const first = setup.captureCharFrame();
        const next = first.indexOf("›");
        await setup.mockMouse.click(next, 0);
        await setup.flush();
        expect(setup.captureCharFrame()).not.toBe(first);
        view.update(tabs, "999", 24);
        await setup.flush();
        expect(view.box.findDescendantById("sidebar-tab-select:999")).toBeDefined();
        expect(setup.captureCharFrame()).toContain("Crow 999");
        expect(setup.captureCharFrame().slice(19, 24)).toBe(" +  ›");
        view.update(tabs, "999", 20);
        await setup.flush();
        expect(setup.captureCharFrame().slice(15, 20)).toBe(" +  ›");
        expect(view.box.findDescendantById("sidebar-tab-previous")).toBeDefined();
        expect(view.box.findDescendantById("sidebar-tab-next")).toBeDefined();
        view.update(tabs, "999", 16);
        await setup.flush();
        expect(setup.captureCharFrame().slice(11, 16)).toBe(" +  ›");
        expect(view.box.findDescendantById("sidebar-tab-back")).toBeDefined();
        expect(view.box.findDescendantById("sidebar-tab-select:999")).toBeDefined();
        const add = view.box.findDescendantById("sidebar-tab-add")!;
        const hide = view.box.findDescendantById("sidebar-tab-hide")!;
        for (let x = add.x; x < add.x + add.width; x++) await setup.mockMouse.click(x, add.y);
        await setup.mockMouse.click(hide.x, hide.y);
        expect(added).toBe(3);
        expect(hidden).toBe(1);
        const previous = view.box.findDescendantById("sidebar-tab-previous")!;
        await setup.mockMouse.click(previous.x, previous.y);
        await setup.flush();
        expect(view.box.findDescendantById("sidebar-tab-select:998")).toBeDefined();
    } finally { setup.renderer.destroy(); }
});
