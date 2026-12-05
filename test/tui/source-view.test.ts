import { expect, test } from "bun:test";
import { addDefaultParsers, CodeRenderable, LineNumberRenderable, ScrollBoxRenderable, SyntaxStyle, parseColor } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { createTuiSourceView, repaintTuiSourceView } from "../../clients/tui/source-view.ts";
import { FALLBACK_TUI_THEME } from "../../clients/tui/theme.ts";
import { waitForRender } from "./render-wait.ts";

const diffGrammar = new URL("./fixtures/tree-sitter-diff/", import.meta.url).pathname;
addDefaultParsers([{
    filetype: "diff",
    wasm: `${diffGrammar}tree-sitter-diff.wasm`,
    queries: { highlights: [`${diffGrammar}highlights.scm`] },
}]);

test("source numbers logical lines once across wrapping and resize", async () => {
    const setup = await createTestRenderer({ width: 24, height: 20 });
    const style = SyntaxStyle.fromStyles({});
    const text = ["0123456789 0123456789 0123456789", ...Array.from({ length: 11 }, (_, i) => `line${i + 2}`)].join("\n");
    const view = createTuiSourceView(setup.renderer, "crow.unknown", text, style, FALLBACK_TUI_THEME);
    setup.renderer.root.add(view);
    try {
        await waitForRender(setup, () => setup.captureCharFrame().includes("line12"));
        const lines = setup.captureCharFrame().split("\n");
        expect(lines[0]).toMatch(/^\s*1\s+0123456789/);
        const secondLine = lines.findIndex((line) => line.includes("line2"));
        expect(secondLine).toBeGreaterThan(1);
        for (const wrapped of lines.slice(1, secondLine)) expect(wrapped).toMatch(/^\s+0123456789/);
        expect(lines[secondLine]).toMatch(/^\s+2\s+line2/);
        expect(lines.find((line) => line.includes("line10"))).toMatch(/^\s*10\s+line10/);
        const code = view.getChildren().find((child) => child instanceof CodeRenderable) as CodeRenderable;
        expect(code.filetype).toBeUndefined();
        expect(code.plainText).toBe(text);
        expect(code.selectable).toBe(true);
        setup.renderer.resize(50, 20);
        await waitForRender(setup, () => setup.captureCharFrame().split("\n")[1]?.includes("line2") === true);
        expect(view).toBeInstanceOf(LineNumberRenderable);
    } finally {
        view.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
    }
});

test("source stays numbered when the pane scrolls", async () => {
    const setup = await createTestRenderer({ width: 24, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const scroll = new ScrollBoxRenderable(setup.renderer, { width: "100%", height: 6 });
    const content = Array.from({ length: 30 }, (_, index) => `crow line ${index + 1}`).join("\n");
    const view = createTuiSourceView(setup.renderer, "crow.unknown", content, style, FALLBACK_TUI_THEME);
    scroll.add(view);
    setup.renderer.root.add(scroll);
    try {
        await waitForRender(setup, () => setup.captureCharFrame().includes("crow line 1"));
        scroll.scrollTo(15);
        await waitForRender(setup, () => setup.captureCharFrame().includes("crow line 16"));
        const line = setup.captureCharFrame().split("\n").find((row) => row.includes("crow line 16"));
        expect(line).toMatch(/^\s*16\s+crow line 16/);
    } finally {
        scroll.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
    }
});

test("source renders syntax colors with the registered parser", async () => {
    const setup = await createTestRenderer({ width: 32, height: 8 });
    const style = SyntaxStyle.fromStyles({ "diff.plus": { fg: "#00ff00" }, "diff.minus": { fg: "#ff0000" } });
    const view = createTuiSourceView(setup.renderer, "crow.diff", "+new crow\n-old crow", style, FALLBACK_TUI_THEME);
    setup.renderer.root.add(view);
    try {
        await waitForRender(setup, () => setup.captureSpans().lines.some((line) => line.spans.some((span) =>
            span.text.includes("+new crow") && span.fg.equals(parseColor("#00ff00")))));
        const spans = setup.captureSpans().lines.flatMap((line) => line.spans);
        expect(spans.find((span) => span.text.includes("-old crow"))?.fg).toEqual(parseColor("#ff0000"));
    } finally {
        view.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
    }
});

test("source uses the filename and repaints its theme", async () => {
    const setup = await createTestRenderer({ width: 30, height: 8 });
    const first = SyntaxStyle.fromStyles({});
    const second = SyntaxStyle.fromStyles({});
    const view = createTuiSourceView(setup.renderer, "src/crow.ts", "const crow = 1;", first, FALLBACK_TUI_THEME);
    setup.renderer.root.add(view);
    try {
        const code = view.getChildren().find((child) => child instanceof CodeRenderable) as CodeRenderable;
        expect(code.filetype).toBe("typescript");
        const theme = { ...FALLBACK_TUI_THEME, text: "#112233", muted: "#445566", background: "#778899" };
        repaintTuiSourceView(view, second, theme);
        expect(code.syntaxStyle).toBe(second);
        expect(code.fg).toEqual(parseColor(theme.text));
        expect(view.fg).toEqual(parseColor(theme.muted));
        expect(view.bg).toEqual(parseColor(theme.background));
    } finally {
        view.destroyRecursively();
        first.destroy();
        second.destroy();
        setup.renderer.destroy();
    }
});
