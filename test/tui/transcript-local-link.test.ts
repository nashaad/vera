import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SyntaxStyle, TextAttributes, TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

import { createTuiMarkdownEntry } from "../../clients/tui/markdown-entry.ts";
import { installTuiTextLinkHandler, tuiLocalLinkTarget } from "../../clients/tui/markdown-links.ts";
import { isTuiLocalFile } from "../../clients/tui/right-pane-documents.ts";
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

test("assistant source mentions are underlined and open without changing other links", async () => {
    const setup = await createTestRenderer({ width: 180, height: 12 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const external: string[] = [];
    const node = createTuiMarkdownEntry(
        setup.renderer,
        "source-mentions",
        { kind: "assistant", text: "See clients/ui/src/crow.tsx, `src/deck.ts:17`, [src/label.ts](src/target.ts), and https://example.com/src/reef.ts." },
        style,
        "#ffffff",
        0,
        false,
        (url) => { external.push(url); },
        (path) => { local.push(path); },
        async () => true,
    );
    setup.renderer.root.add(node!);
    try {
        await waitForRender(setup, () => {
            const spans = setup.captureSpans().lines.flatMap((line) => line.spans);
            return ["clients/ui/src/crow.tsx", "src/deck.ts:17"].every((path) =>
                spans.some((span) => span.text.includes(path) && (span.attributes & TextAttributes.UNDERLINE) !== 0));
        });
        const spans = setup.captureSpans().lines.flatMap((line) => line.spans);
        for (const path of ["clients/ui/src/crow.tsx", "src/deck.ts:17"]) {
            const rendered = spans.filter((span) => span.text.includes(path));
            expect(rendered.length).toBeGreaterThan(0);
            expect(rendered.every((span) => (span.attributes & TextAttributes.UNDERLINE) !== 0)).toBe(true);
        }
        const lines = setup.captureCharFrame().split("\n");
        for (const label of ["clients/ui/src/crow.tsx", "src/deck.ts:17", "src/label.ts", "https://example.com/src/reef.ts"]) {
            const row = lines.findIndex((line) => line.includes(label));
            expect(row).toBeGreaterThanOrEqual(0);
            await setup.mockMouse.click(lines[row]!.indexOf(label), row);
        }
        expect(local).toEqual(["clients/ui/src/crow.tsx", "src/deck.ts", "src/target.ts"]);
        expect(external).toEqual(["https://example.com/src/reef.ts"]);
    } finally {
        node?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
    }
});

test("backticked paths with spaces open as complete filenames", async () => {
    const setup = await createTestRenderer({ width: 100, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const node = createTuiMarkdownEntry(
        setup.renderer,
        "source-path-with-spaces",
        { kind: "assistant", text: "Open `src/file name.ts` and not src/other wrong.ts." },
        style,
        "#ffffff",
        0,
        false,
        () => {},
        (path) => { local.push(path); },
        async () => true,
    );
    setup.renderer.root.add(node!);
    try {
        await waitForRender(setup, () => setup.captureSpans().lines.some((line) =>
            line.spans.some((span) => span.text.includes("src/file name.ts") && (span.attributes & TextAttributes.UNDERLINE) !== 0)));
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes("src/file name.ts"));
        await setup.mockMouse.click(lines[row]!.indexOf("src/file"), row);
        await setup.mockMouse.click(lines[row]!.indexOf("name.ts"), row);
        await setup.mockMouse.click(lines[row]!.indexOf("wrong.ts"), row);
        expect(local).toEqual(["src/file name.ts", "src/file name.ts"]);
    } finally {
        node?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
    }
});

test("a wrapped source mention remains clickable on its continuation", async () => {
    const setup = await createTestRenderer({ width: 24, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const node = createTuiMarkdownEntry(
        setup.renderer,
        "wrapped-source-path",
        { kind: "assistant", text: "See clients/ui/src/workbench/crow.tsx now." },
        style,
        "#ffffff",
        0,
        false,
        () => {},
        (path) => { local.push(path); },
        async () => true,
    );
    setup.renderer.root.add(node!);
    try {
        await waitForRender(setup, () => setup.captureCharFrame().includes("crow.tsx"));
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes("crow.tsx"));
        expect(row).toBeGreaterThan(0);
        await setup.mockMouse.click(lines[row]!.indexOf("crow.tsx"), row);
        expect(local).toEqual(["clients/ui/src/workbench/crow.tsx"]);
    } finally {
        node?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
    }
});

test("an unquoted ambiguous phrase stays plain before the same quoted path", async () => {
    const setup = await createTestRenderer({ width: 100, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const node = createTuiMarkdownEntry(
        setup.renderer,
        "ambiguous-source-path",
        { kind: "assistant", text: "src/file name.ts then `src/file name.ts`" },
        style,
        "#ffffff",
        0,
        false,
        () => {},
        (path) => { local.push(path); },
        async () => true,
    );
    setup.renderer.root.add(node!);
    try {
        await waitForRender(setup, () => setup.captureCharFrame().includes(" then "));
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes(" then "));
        await setup.mockMouse.click(lines[row]!.indexOf("name.ts"), row);
        await setup.mockMouse.click(lines[row]!.lastIndexOf("name.ts"), row);
        expect(local).toEqual(["src/file name.ts"]);
    } finally {
        node?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
    }
});

test("adjacent paths and repeated spaced code spans each open", async () => {
    const setup = await createTestRenderer({ width: 120, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const node = createTuiMarkdownEntry(
        setup.renderer,
        "adjacent-source-paths",
        { kind: "assistant", text: "src/a.ts src/b.ts `src/file name.ts` `src/file name.ts`" },
        style,
        "#ffffff",
        0,
        false,
        () => {},
        (path) => { local.push(path); },
        async () => true,
    );
    setup.renderer.root.add(node!);
    try {
        await waitForRender(setup, () => setup.captureSpans().lines.some((line) =>
            line.spans.some((span) => span.text.includes("src/file name.ts") && (span.attributes & TextAttributes.UNDERLINE) !== 0)));
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes("src/a.ts"));
        const line = lines[row]!;
        for (const column of [line.indexOf("src/a.ts"), line.indexOf("src/b.ts"), line.indexOf("src/file name.ts"), line.lastIndexOf("src/file name.ts")]) {
            await setup.mockMouse.click(column, row);
        }
        expect(local).toEqual(["src/a.ts", "src/b.ts", "src/file name.ts", "src/file name.ts"]);
    } finally {
        node?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
    }
});

test("Unicode source mentions use display columns", async () => {
    const setup = await createTestRenderer({ width: 80, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const node = createTuiMarkdownEntry(
        setup.renderer, "unicode-source-path", { kind: "assistant", text: "界 `src/鸦 file.ts`" },
        style, "#ffffff", 0, false, () => {}, (path) => { local.push(path); }, async () => true,
    );
    setup.renderer.root.add(node!);
    try {
        await waitForRender(setup, () => setup.captureSpans().lines.some((line) => line.spans.some((span) =>
            span.text.includes("src/鸦 file.ts") && (span.attributes & TextAttributes.UNDERLINE) !== 0)));
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes("src/鸦 file.ts"));
        const column = Bun.stringWidth(lines[row]!.slice(0, lines[row]!.indexOf("鸦")));
        await setup.mockMouse.click(column, row);
        expect(local).toEqual(["src/鸦 file.ts"]);
    } finally {
        node?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
    }
});

test("source-looking text inside fenced code stays code", async () => {
    const setup = await createTestRenderer({ width: 60, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const node = createTuiMarkdownEntry(
        setup.renderer, "fenced-source-path", { kind: "assistant", text: "```ts\nsrc/crow.ts\n```" },
        style, "#ffffff", 0, false, () => {}, (path) => { local.push(path); },
    );
    setup.renderer.root.add(node!);
    try {
        await waitForRender(setup, () => setup.captureCharFrame().includes("src/crow.ts"));
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes("src/crow.ts"));
        await setup.mockMouse.click(lines[row]!.indexOf("src/crow.ts"), row);
        expect(local).toEqual([]);
    } finally {
        node?.destroyRecursively();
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

test("assistant names underline and open only when the file exists", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-existing-names-"));
    const setup = await createTestRenderer({ width: 140, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const external: string[] = [];
    let node: ReturnType<typeof createTuiMarkdownEntry> | undefined;
    try {
        await writeFile(join(directory, "config.json"), "{}\n");
        await mkdir(join(directory, "src"));
        await writeFile(join(directory, "src", "deck.ts"), "export const deck = true;\n");
        node = createTuiMarkdownEntry(
            setup.renderer,
            "existing-names",
            { kind: "assistant", text: "Set `airlock.enabled` to false in `config.json`. See src/deck.ts:3 and src/missing.ts." },
            style,
            "#ffffff",
            0,
            false,
            (url) => { external.push(url); },
            (path) => { local.push(path); },
            (path) => isTuiLocalFile(path, directory),
        );
        setup.renderer.root.add(node!);
        await waitForRender(setup, () => {
            const spans = setup.captureSpans().lines.flatMap((line) => line.spans);
            return ["config.json", "src/deck.ts:3"].every((path) =>
                spans.some((span) => span.text.includes(path) && (span.attributes & TextAttributes.UNDERLINE) !== 0));
        });
        const spans = setup.captureSpans().lines.flatMap((line) => line.spans);
        for (const name of ["airlock.enabled", "src/missing.ts"]) {
            const rendered = spans.filter((span) => span.text.includes(name));
            expect(rendered.length).toBeGreaterThan(0);
            expect(rendered.some((span) => (span.attributes & TextAttributes.UNDERLINE) !== 0)).toBe(false);
        }
        const lines = setup.captureCharFrame().split("\n");
        for (const label of ["airlock.enabled", "config.json", "src/deck.ts", "src/missing.ts"]) {
            const row = lines.findIndex((line) => line.includes(label));
            expect(row).toBeGreaterThanOrEqual(0);
            await setup.mockMouse.click(lines[row]!.indexOf(label), row);
        }
        expect(local).toEqual(["config.json", "src/deck.ts"]);
        expect(external).toEqual([]);
    } finally {
        node?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
        await rm(directory, { recursive: true, force: true });
    }
});
