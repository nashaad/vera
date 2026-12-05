import { expect, test } from "bun:test";
import { parseColor } from "@opentui/core";
import { TUI_ELEMENT } from "../../clients/tui/palette.ts";
import { createTestRenderer } from "@opentui/core/testing";
import { createRightPanePickerView } from "../../clients/tui/right-pane-picker-view.ts";
import { buildRightPanePicker } from "../../clients/tui/right-pane-picker-model.ts";

const rows = buildRightPanePicker({
    sideChats: [{ id: "crow", title: "Crow's map", description: "Chart the reef" }],
    subagents: [{ id: "mate", title: "First mate", description: "Completed" }],
    files: ["/ship/map.ts"],
}).request.rows;

test("sidebar picker renders grouped two-line rows and a monochrome cursor", async () => {
    const setup = await createTestRenderer({ width: 44, height: 24 });
    const view = createRightPanePickerView(setup.renderer, 44, 24);
    setup.renderer.root.add(view.surface);
    try {
        view.update(rows);
        await setup.renderOnce();
        const frame = setup.captureCharFrame();
        const first = frame.split("\n").findIndex((line) => line.includes("+ New BTW"));
        for (const line of setup.captureSpans().lines.slice(first, first + 2)) {
            const highlighted = line.spans.filter((span) => span.bg.toInts().join() === parseColor(TUI_ELEMENT).toInts().join());
            expect(highlighted.reduce((width, span) => width + Bun.stringWidth(span.text), 0)).toBe(44);
        }
        expect(frame).toContain("Open in sidebar");
        expect(frame).toContain("› + New BTW");
        expect(frame).toContain("Read-only chat with this conversation");
        expect(frame).toContain("Side chats  1");
        expect(frame).toContain("Subagents  1");
        expect(frame).toContain("Files  1");
        expect(frame).toContain("/ship");
        expect(frame).toContain("enter open · esc back · ↑↓ move · p path");
        expect(view.select()).toBe("new-chat");
        view.move("down");
        await setup.renderOnce();
        expect(setup.captureCharFrame()).toContain("› Crow's map");
        expect(view.select()).toBe("side-chat:crow");
    } finally { view.destroy(); setup.renderer.destroy(); }
});

test("sidebar picker scrolls selection and resizes without losing it", async () => {
    const setup = await createTestRenderer({ width: 40, height: 14 });
    const view = createRightPanePickerView(setup.renderer, 40, 14);
    setup.renderer.root.add(view.surface);
    try {
        view.update(rows);
        for (let i = 0; i < 10; i++) view.move("down");
        await setup.renderOnce();
        expect(view.select()).toBe("file:/ship/map.ts");
        expect(setup.captureCharFrame()).toContain("› map.ts");
        view.resize(28, 10);
        await setup.renderOnce();
        expect(setup.captureCharFrame()).toContain("› map.ts");
        expect(view.select()).toBe("file:/ship/map.ts");
        view.move("up");
        expect(view.select()).toBe("subagent:mate");
    } finally { view.destroy(); setup.renderer.destroy(); }
});

test("sidebar picker click selects only rows and preserves opaque ids", async () => {
    const setup = await createTestRenderer({ width: 44, height: 24 });
    const view = createRightPanePickerView(setup.renderer, 44, 24);
    setup.renderer.root.add(view.surface);
    try {
        view.update(rows);
        await setup.renderOnce();
        const lines = setup.captureCharFrame().split("\n");
        expect(view.click(2, lines.findIndex((line) => line.includes("Side chats  1")))).toBeUndefined();
        expect(view.click(2, lines.findIndex((line) => line.includes("Chart the reef")))).toBe("side-chat:crow");
        expect(view.select()).toBe("side-chat:crow");
        expect(view.click(2, lines.findIndex((line) => line.includes("+ New BTW")))).toBe("new-chat");
        view.update([]);
        expect(view.select()).toBeUndefined();
    } finally { view.destroy(); setup.renderer.destroy(); }
});

test("welcome guidance is nonselectable and leaves the path action usable", async () => {
    const setup = await createTestRenderer({ width: 70, height: 12 });
    const notice = "You can start a BTW after your first message in the main chat.";
    const view = createRightPanePickerView(setup.renderer, 70, 12, notice);
    setup.renderer.root.add(view.surface);
    try {
        view.update([{ id: "path", label: "Enter a local path" }]);
        await setup.renderOnce();
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes(notice));
        expect(row).toBeGreaterThanOrEqual(0);
        expect(view.click(2, row)).toBeUndefined();
        expect(view.select()).toBe("path");
        expect(setup.captureCharFrame()).not.toContain("New BTW");
    } finally { view.destroy(); setup.renderer.destroy(); }
});
