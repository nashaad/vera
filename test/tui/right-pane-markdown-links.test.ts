import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SyntaxStyle } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

import { openRightPaneLocalFile } from "../../clients/tui/main/right-pane.ts";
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
