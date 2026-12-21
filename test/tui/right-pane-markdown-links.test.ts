import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodeRenderable, LineNumberRenderable, SyntaxStyle, TextAttributes } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

import { openRightPaneLocalFile } from "../../clients/tui/main/right-pane.ts";
import { createTuiMarkdownEntry } from "../../clients/tui/markdown-entry.ts";
import { isTuiLocalFile } from "../../clients/tui/right-pane-documents.ts";
import { FALLBACK_TUI_THEME } from "../../clients/tui/theme.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { TuiRightPaneState } from "../../clients/tui/right-pane-state.ts";
import { waitForRender } from "./render-wait.ts";

test("links in a Markdown tab resolve relative to that document", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-pane-links-"));
    const setup = await createTestRenderer({ width: 100, height: 12 });
    const style = SyntaxStyle.fromStyles({});
    const document = join(directory, "docs", "log.md");
    const source = join(directory, "src", "crow.ts");
    let shown = false;
    let focused = false;
    const rt = {
        client: { workspace: directory },
        state: {},
        renderer: setup.renderer,
        markdownStyle: style,
        theme: { text: "#ffffff" },
        rightPane: new TuiRightPaneState(),
        hostedSidebar: { attachments: [] },
        sidebarEntryNodes: [],
        sidebarEntryNodeKinds: [],
        composeSurfaceGeneration: 0,
        sidebar: {
            content: { scrollTop: 0, scrollTo() {} },
            setTabs() {}, clear() {}, setDocumentFocused() {},
            isShown: () => shown,
            isFocused: () => focused,
            setFocused(value: boolean) { focused = value; },
            open() { shown = true; },
            close() { shown = false; },
            replaceRendered(entries: { node: Parameters<typeof setup.renderer.root.add>[0] }[]) {
                for (const entry of entries) setup.renderer.root.add(entry.node);
            },
        },
    } as unknown as TuiRuntime;
    try {
        await mkdir(join(directory, "docs"));
        await mkdir(join(directory, "src"));
        await writeFile(document, "See [source](../src/crow.ts).\n");
        await writeFile(source, "const crow = true;\n");
        await openRightPaneLocalFile(rt, document);
        await waitForRender(setup, () => setup.captureCharFrame().includes("source"));
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes("source"));
        expect(row).toBeGreaterThanOrEqual(0);
        await setup.mockMouse.click(lines[row]!.indexOf("source"), row);
        await waitForRender(setup, () => setup.captureCharFrame().includes("const crow = true;"));
        expect(rt.rightPane.selectedId).toBe(`document:${source}`);
        expect(rt.rightPane.tabs.map((tab) => tab.id)).toEqual([
            `document:${document}`,
            `document:${source}`,
        ]);
    } finally {
        rt.rightPaneDocumentNode?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
        await rm(directory, { recursive: true, force: true });
    }
});

test("a source mention opens the existing document tab as numbered source", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-pane-source-"));
    const setup = await createTestRenderer({ width: 100, height: 12 });
    const style = SyntaxStyle.fromStyles({});
    const source = join(directory, "src", "crow file.ts");
    let shown = false;
    let focused = false;
    const rt = {
        client: { workspace: directory },
        state: {},
        renderer: setup.renderer,
        markdownStyle: style,
        theme: FALLBACK_TUI_THEME,
        rightPane: new TuiRightPaneState(),
        hostedSidebar: { attachments: [] },
        sidebarEntryNodes: [],
        sidebarEntryNodeKinds: [],
        composeSurfaceGeneration: 0,
        sidebar: {
            content: { scrollTop: 0, scrollTo() {} },
            setTabs() {}, clear() {}, setDocumentFocused() {},
            isShown: () => shown,
            isFocused: () => focused,
            setFocused(value: boolean) { focused = value; },
            open() { shown = true; },
            close() { shown = false; },
            replaceRendered(entries: { node: Parameters<typeof setup.renderer.root.add>[0] }[]) {
                for (const entry of entries) setup.renderer.root.add(entry.node);
            },
        },
    } as unknown as TuiRuntime;
    let reply: ReturnType<typeof createTuiMarkdownEntry> | undefined;
    try {
        await mkdir(join(directory, "src"));
        await writeFile(source, "const crow = true;\nconst ship = false;\n");
        reply = createTuiMarkdownEntry(
            setup.renderer, "source-reply", { kind: "assistant", text: "Open `src/crow file.ts`." },
            style, FALLBACK_TUI_THEME.text, 0, false, () => {},
            (path) => openRightPaneLocalFile(rt, path),
            (path) => isTuiLocalFile(path, directory),
        );
        setup.renderer.root.add(reply!);
        await waitForRender(setup, () => setup.captureSpans().lines.some((line) => line.spans.some((span) =>
            span.text.includes("src/crow file.ts") && (span.attributes & TextAttributes.UNDERLINE) !== 0)));
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes("src/crow file.ts"));
        await setup.mockMouse.click(lines[row]!.indexOf("crow file.ts"), row);
        await waitForRender(setup, () => setup.captureCharFrame().includes("const crow = true;"));
        expect(rt.rightPane.selectedId).toBe(`document:${source}`);
        expect(rt.rightPaneDocumentNode).toBeInstanceOf(LineNumberRenderable);
        const code = rt.rightPaneDocumentNode?.getChildren().find((child) => child instanceof CodeRenderable);
        expect(code).toBeInstanceOf(CodeRenderable);
        expect((code as CodeRenderable).filetype).toBe("typescript");
        expect(setup.captureCharFrame().split("\n").find((line) => line.includes("const crow = true;"))).toMatch(/1\s+const crow = true;/);
    } finally {
        rt.rightPaneDocumentNode?.destroyRecursively();
        reply?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
        await rm(directory, { recursive: true, force: true });
    }
});

test("a backticked basename opens its text file in the document tab", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-pane-haiku-"));
    const setup = await createTestRenderer({ width: 100, height: 12 });
    const style = SyntaxStyle.fromStyles({});
    const source = join(directory, "dummy-haiku.txt");
    const contents = "The crow guards the mast\nMoonlight rests upon the sea\nSails dream in the dark\n";
    let shown = false;
    let focused = false;
    const rt = {
        client: { workspace: directory },
        state: {},
        renderer: setup.renderer,
        markdownStyle: style,
        theme: FALLBACK_TUI_THEME,
        rightPane: new TuiRightPaneState(),
        hostedSidebar: { attachments: [] },
        sidebarEntryNodes: [],
        sidebarEntryNodeKinds: [],
        composeSurfaceGeneration: 0,
        sidebar: {
            content: { scrollTop: 0, scrollTo() {} },
            setTabs() {}, clear() {}, setDocumentFocused() {},
            isShown: () => shown,
            isFocused: () => focused,
            setFocused(value: boolean) { focused = value; },
            open() { shown = true; },
            close() { shown = false; },
            replaceRendered(entries: { node: Parameters<typeof setup.renderer.root.add>[0] }[]) {
                for (const entry of entries) setup.renderer.root.add(entry.node);
            },
        },
    } as unknown as TuiRuntime;
    let reply: ReturnType<typeof createTuiMarkdownEntry> | undefined;
    try {
        await writeFile(source, contents);
        reply = createTuiMarkdownEntry(
            setup.renderer, "haiku-reply", { kind: "assistant", text: "Created `dummy-haiku.txt` with:" },
            style, FALLBACK_TUI_THEME.text, 0, false, () => {},
            (path) => openRightPaneLocalFile(rt, path),
            (path) => isTuiLocalFile(path, directory),
        );
        setup.renderer.root.add(reply!);
        await waitForRender(setup, () => setup.captureSpans().lines.some((line) => line.spans.some((span) =>
            span.text.includes("dummy-haiku.txt") && (span.attributes & TextAttributes.UNDERLINE) !== 0)));
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes("dummy-haiku.txt"));
        await setup.mockMouse.click(lines[row]!.indexOf("dummy-haiku.txt"), row);
        await waitForRender(setup, () => setup.captureCharFrame().includes("The crow guards the mast"));
        expect(rt.rightPane.selectedId).toBe(`document:${source}`);
        expect(rt.rightPaneDocumentNode).toBeInstanceOf(LineNumberRenderable);
        const code = rt.rightPaneDocumentNode?.getChildren().find((child) => child instanceof CodeRenderable);
        expect(code).toBeInstanceOf(CodeRenderable);
        expect((code as CodeRenderable).content).toBe(contents);
        expect((code as CodeRenderable).filetype).toBeUndefined();
    } finally {
        rt.rightPaneDocumentNode?.destroyRecursively();
        reply?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
        await rm(directory, { recursive: true, force: true });
    }
});

test("basename mentions preserve prose and external links", async () => {
    const setup = await createTestRenderer({ width: 180, height: 8 });
    const style = SyntaxStyle.fromStyles({});
    const local: string[] = [];
    const external: string[] = [];
    const reply = createTuiMarkdownEntry(
        setup.renderer,
        "basename-reply",
        { kind: "assistant", text: "Created dummy-haiku.txt, `ship log.txt` and report.xyz for version v1.2; see https://example.com/reef.txt." },
        style, FALLBACK_TUI_THEME.text, 0, false,
        (url) => { external.push(url); },
        (path) => { local.push(path); },
        async () => true,
    );
    setup.renderer.root.add(reply!);
    try {
        await waitForRender(setup, () => setup.captureSpans().lines.some((line) => line.spans.some((span) =>
            span.text.includes("ship log.txt") && (span.attributes & TextAttributes.UNDERLINE) !== 0)));
        const lines = setup.captureCharFrame().split("\n");
        for (const text of ["dummy-haiku.txt", "ship log.txt", "report.xyz", "v1.2", "https://example.com/reef.txt"]) {
            const row = lines.findIndex((line) => line.includes(text));
            expect(row).toBeGreaterThanOrEqual(0);
            await setup.mockMouse.click(lines[row]!.indexOf(text), row);
        }
        expect(local).toEqual(["dummy-haiku.txt", "ship log.txt", "report.xyz"]);
        expect(external).toEqual(["https://example.com/reef.txt"]);
    } finally {
        reply?.destroyRecursively();
        style.destroy();
        setup.renderer.destroy();
    }
});
