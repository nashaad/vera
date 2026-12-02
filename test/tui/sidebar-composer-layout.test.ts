import { expect, test } from "bun:test";
import { BoxRenderable, SyntaxStyle } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { createTuiComposer, createTuiComposerPanel } from "../../clients/tui/composer.ts";
import { createTuiSidebar } from "../../clients/tui/sidebar.ts";

test("main and side composers stay inside their columns at target sizes", async () => {
    const setup = await createTestRenderer({ width: 120, height: 30 });
    const style = SyntaxStyle.fromStyles({});
    const transcript = new BoxRenderable(setup.renderer, { flexGrow: 1, width: "100%" });
    const sidebar = createTuiSidebar({
        renderer: setup.renderer,
        transcript,
        syntaxStyle: style,
        theme: { handle: "#333333", handleActive: "#666666", muted: "#888888", text: "#ffffff", focus: "#22c55e", inactive: "#4b5563" },
    });
    const main = createTuiComposer(setup.renderer, () => {}, undefined, "main-editor");
    const side = createTuiComposer(setup.renderer, () => {}, undefined, "side-editor");
    const { panel } = createTuiComposerPanel(setup.renderer, main);
    sidebar.setMainComposer(panel);
    sidebar.setComposer(side);
    sidebar.open();
    setup.renderer.root.add(sidebar.body);
    try {
        for (const [width, height] of [[120, 30], [90, 24]] as const) {
            setup.resize(width, height);
            await setup.flush();
            expect(main.width).toBeGreaterThan(20);
            expect(side.width).toBeGreaterThan(15);
            expect(main.screenX + main.width).toBeLessThan(side.screenX);
            expect(side.screenX + side.width).toBeLessThanOrEqual(width);
            expect(main.screenY + main.height).toBeLessThanOrEqual(height - 2);
            expect(side.screenY + side.height).toBeLessThanOrEqual(height - 2);
        }
        sidebar.setComposer(undefined);
        await setup.flush();
        expect(side.parent).toBeNull();
        sidebar.setComposer(side);
        await setup.flush();
        expect(side.parent).not.toBeNull();
    } finally {
        setup.renderer.destroy();
        style.destroy();
    }
});
