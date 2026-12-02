import { expect, test } from "bun:test";
import { SyntaxStyle, TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

import { createTuiMarkdownEntry } from "../../clients/tui/markdown-entry.ts";
import { installTuiTextLinkHandler, tuiLocalLinkTarget } from "../../clients/tui/markdown-links.ts";
import { waitForRender } from "./render-wait.ts";

test("local link targets reject remote and malformed addresses", () => {
    expect(tuiLocalLinkTarget("file:///tmp/pirate%20crow.md")).toBe("/tmp/pirate crow.md");
    expect(tuiLocalLinkTarget("docs/crow.ts")).toBe("docs/crow.ts");
    expect(tuiLocalLinkTarget("docs/pirate%20crow.ts#L8")).toBe("docs/pirate crow.ts");
    expect(tuiLocalLinkTarget("file:///tmp/crow.ts#L8")).toBe("/tmp/crow.ts");
    for (const target of ["https://example.com/a", "obsidian://open?file=a", "file://remote/a", "file:///tmp/%00", "//remote/a", "#section", "bad%00name", "bad%zz"]) {
        expect(tuiLocalLinkTarget(target)).toBeUndefined();
    }
});

test("transcript links dispatch local files without changing external links", async () => {
    const setup = await createTestRenderer({ width: 100, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const external: string[] = [];
    const node = createTuiMarkdownEntry(
        setup.renderer,
        "transcript-local-links",
        { kind: "assistant", text: "[source](file:///tmp/crow.ts) [image](images/crow.png) [web](https://example.com)" },
        style,
        "#ffffff",
        0,
        false,
        (url) => { external.push(url); },
        (path) => { local.push(path); },
    );
    setup.renderer.root.add(node!);
    try {
        await waitForRender(setup, () => setup.captureCharFrame().includes("web"));
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes("source"));
        for (const label of ["source", "image", "web"]) {
            await setup.mockMouse.click(lines[row]!.indexOf(label), row);
        }
        expect(local).toEqual(["/tmp/crow.ts", "images/crow.png"]);
        expect(external).toEqual(["https://example.com"]);
    } finally {
        node?.destroy();
        style.destroy();
        setup.renderer.destroy();
    }
});

test("bare file URLs in transcript Markdown and text open locally", async () => {
    const setup = await createTestRenderer({ width: 120, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const external: string[] = [];
    const openLocal = (path: string) => { local.push(path); };
    const openExternal = (url: string) => { external.push(url); };
    const markdown = createTuiMarkdownEntry(
        setup.renderer,
        "transcript-bare-local-link",
        { kind: "assistant", text: "File file:///tmp/crow.ts and https://example.com" },
        style,
        "#ffffff",
        0,
        false,
        openExternal,
        openLocal,
    );
    const text = new TextRenderable(setup.renderer, {
        id: "transcript-bare-local-text",
        content: "Image file:///tmp/crow.png.",
        width: "100%",
    });
    installTuiTextLinkHandler(text, openExternal, openLocal);
    setup.renderer.root.add(markdown!);
    setup.renderer.root.add(text);
    try {
        await waitForRender(setup, () => {
            const frame = setup.captureCharFrame();
            return frame.includes("crow.ts") && frame.includes("crow.png") && frame.includes("example.com");
        });
        const lines = setup.captureCharFrame().split("\n");
        for (const label of ["file:///tmp/crow.ts", "https://example.com", "file:///tmp/crow.png"]) {
            const row = lines.findIndex((line) => line.includes(label));
            expect(row).toBeGreaterThanOrEqual(0);
            await setup.mockMouse.click(lines[row]!.indexOf(label), row);
        }
        expect(local).toEqual(["/tmp/crow.ts", "/tmp/crow.png"]);
        expect(external).toEqual(["https://example.com"]);
    } finally {
        markdown?.destroy();
        text.destroy();
        style.destroy();
        setup.renderer.destroy();
    }
});
